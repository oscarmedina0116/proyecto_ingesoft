import express, { Express } from 'express';
import { AddressInfo } from 'net';
import { Server } from 'http';
import { Mock, vi } from 'vitest';
import { GoogleApiConfigService } from '../../../shared/config/google-api-config';
import { GlobalErrorHandler } from '../../../shared/middlewares/error-handler';
import {
  InstitutionalUserPayload,
  JwtAuthMiddleware,
} from '../../../shared/middlewares/auth-jwt';
import { TokenCipherService } from '../../../shared/security/token-cipher';
import { GoogleCalendarController } from '../google-calendar.controller';
import { CalendarSyncStateCode } from '../google-calendar.dto';
import { GoogleCalendarExternalGateway } from '../google-calendar.gateway';
import { GoogleCalendarLinksHelper } from '../google-calendar-links.helper';
import {
  GoogleCalendarQuery,
  PendingOutboxTaskRow,
  StoredGoogleConnectionRow,
  StudentReservationViewRow,
} from '../google-calendar.query';
import { GoogleCalendarService } from '../google-calendar.service';

/**
 * [T08 / SCRUM-13] Utilidades compartidas por las pruebas de integración y seguridad del slice
 * `google-calendar-sync`: un repositorio en memoria que imita a PostgreSQL, un gateway de Google
 * simulado y una aplicación Express real con el controlador, JWT y el manejador global de errores.
 */

export const STUDENT_A: InstitutionalUserPayload = {
  usuarioId: 'a0000000-0000-4aaa-aaaa-000000000001',
  nombres: 'Camila Andrea',
  apellidos: 'Rodríguez Muñoz',
  correo: 'carodriguezm@unal.edu.co',
  codigoEstudiantil: '2021234501',
  facultad: 'Facultad de Ingeniería',
  rol: 'ESTUDIANTE',
};

export const STUDENT_B: InstitutionalUserPayload = {
  usuarioId: 'b0000000-0000-4bbb-bbbb-000000000002',
  nombres: 'Andrés Felipe',
  apellidos: 'Gómez Pérez',
  correo: 'afgomezp@unal.edu.co',
  codigoEstudiantil: '2020123402',
  facultad: 'Facultad de Ciencias',
  rol: 'ESTUDIANTE',
};

export const SIMULATED_REFRESH_TOKEN = '1//0gIntegrationRefreshToken_UNALSpace';
export const SIMULATED_ACCESS_TOKEN = 'ya29.IntegrationAccessToken';
/**
 * Credenciales OAuth ficticias. Se evita a propósito el formato real de Google
 * (`*.apps.googleusercontent.com` / `GOCSPX-*`) para no activar el escaneo de secretos de GitHub.
 */
export const FAKE_GOOGLE_CLIENT_ID = 'unalspace-client-id-de-pruebas';
export const FAKE_GOOGLE_CLIENT_SECRET = 'unalspace-client-secret-de-pruebas';
export const SECONDARY_CALENDAR_ID =
  'unal-space-integration-cal@group.calendar.google.com';

export interface FakeReservation {
  reservaId: string;
  usuarioId: string;
  estadoReserva: 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' | 'FINALIZADA';
  fechaInicio: Date;
  fechaFin: Date;
  espacioCodigo: string;
  espacioNombre: string;
  ubicacionTexto: string;
  disciplinaNombre: string;
}

interface FakeSyncTask {
  estado: CalendarSyncStateCode;
  intentos: number;
  version: number;
  eventoExiste: boolean;
  sincronizadoEn: Date | null;
  ultimoErrorMensaje: string | null;
}

/**
 * Construye una reserva de prueba que empieza `hoursFromNow` horas después del instante actual.
 */
export function buildReservation(
  reservaId: string,
  usuarioId: string,
  hoursFromNow: number,
  overrides: Partial<FakeReservation> = {}
): FakeReservation {
  let fechaInicio = new Date(Date.now() + hoursFromNow * 3_600_000);
  return {
    reservaId,
    usuarioId,
    estadoReserva: 'CONFIRMADA',
    fechaInicio,
    fechaFin: new Date(fechaInicio.getTime() + 3_600_000),
    espacioCodigo: 'CON-001',
    espacioNombre: 'Concha Acústica – Cancha Mixta 1',
    ubicacionTexto: 'Edificio 761, Zona Deportiva',
    disciplinaNombre: 'Fútbol Sala',
    ...overrides,
  };
}

/**
 * Repositorio en memoria con la misma interfaz pública que `GoogleCalendarQuery`.
 * Aplica las mismas reglas de negocio que las funciones SQL (`fn_resincronizar_citas`, titularidad en reintentos, etc.).
 */
export class InMemoryGoogleCalendarStore {
  public readonly connections = new Map<string, StoredGoogleConnectionRow>();
  public readonly reservations = new Map<string, FakeReservation>();
  public readonly syncTasks = new Map<string, FakeSyncTask>();
  public readonly logs: Array<Record<string, any>> = [];
  private connectionCounter = 0;

  public addReservation(reservation: FakeReservation): void {
    this.reservations.set(reservation.reservaId, reservation);
  }

  private isActiveAndUpcoming(reservation: FakeReservation): boolean {
    return (
      (reservation.estadoReserva === 'PENDIENTE' ||
        reservation.estadoReserva === 'CONFIRMADA') &&
      reservation.fechaFin.getTime() > Date.now()
    );
  }

  private findConnectionById(
    conexionId: string
  ): StoredGoogleConnectionRow | undefined {
    return [...this.connections.values()].find(
      (connection) => connection.id === conexionId
    );
  }

  public buildQuery(): MockedCalendarQuery {
    let store = this;
    let query = {
      findConnectionByUserId: vi.fn(
        async (usuarioId: string) => store.connections.get(usuarioId) || null
      ),
      upsertActiveConnection: vi.fn(async (params: any) => {
        let previous = store.connections.get(params.usuarioId);
        store.connectionCounter += 1;
        let connection: StoredGoogleConnectionRow = {
          id:
            previous?.id ||
            `e0000000-0000-4eee-eeee-${String(store.connectionCounter).padStart(12, '0')}`,
          usuarioId: params.usuarioId,
          googleEmail: params.googleEmail,
          calendarioId: params.calendarioId,
          refreshTokenCifrado: params.refreshTokenCifrado,
          claveVersion: params.claveVersion,
          scopesOtorgados: params.scopesOtorgados,
          estado: 'CONECTADA',
          conectadoEn: new Date(),
          desconectadoEn: null,
          ultimoError: null,
        };
        store.connections.set(params.usuarioId, connection);
        return connection;
      }),
      enqueueFutureReservationsOnConnect: vi.fn(async (usuarioId: string) => {
        let enqueued = 0;
        for (let reservation of store.reservations.values()) {
          if (
            reservation.usuarioId !== usuarioId ||
            !store.isActiveAndUpcoming(reservation)
          ) {
            continue;
          }
          let task = store.syncTasks.get(reservation.reservaId);
          if (task?.estado === 'SINCRONIZADA') {
            continue;
          }
          store.syncTasks.set(reservation.reservaId, {
            estado: 'PENDIENTE',
            intentos: 0,
            version: (task?.version || 0) + 1,
            eventoExiste: task?.eventoExiste || false,
            sincronizadoEn: null,
            ultimoErrorMensaje: null,
          });
          enqueued += 1;
        }
        return enqueued;
      }),
      executeDisconnectFunction: vi.fn(async (usuarioId: string) => {
        let connection = store.connections.get(usuarioId);
        if (connection) {
          store.connections.set(usuarioId, {
            ...connection,
            estado: 'DESCONECTADA',
            refreshTokenCifrado: null,
            desconectadoEn: new Date(),
          });
        }
      }),
      findOutboxTaskByReservationId: vi.fn(async (reservaId: string) =>
        store.buildOutboxTask(reservaId)
      ),
      fetchDuePendingOutboxTasks: vi.fn(async () => []),
      insertSynchronizationLog: vi.fn(async (entry: Record<string, any>) => {
        store.logs.push(entry);
      }),
      markOutboxTaskSynchronized: vi.fn(async (params: any) => {
        let reservaId = params.sincronizacionId.replace(/^sync-/, '');
        let task = store.syncTasks.get(reservaId);
        if (!task || task.version !== params.expectedVersion) {
          return false;
        }
        store.syncTasks.set(reservaId, {
          ...task,
          estado: 'SINCRONIZADA',
          intentos: task.intentos + 1,
          eventoExiste: params.accionEjecutada !== 'ELIMINAR',
          sincronizadoEn: new Date(),
        });
        return true;
      }),
      scheduleRetryOrMarkFailed: vi.fn(async (params: any) => {
        let reservaId = params.sincronizacionId.replace(/^sync-/, '');
        let task = store.syncTasks.get(reservaId)!;
        let nextAttempts = params.currentAttempts + 1;
        let nextState: 'ERROR' | 'PENDIENTE' =
          nextAttempts >= params.maxRetries ? 'ERROR' : 'PENDIENTE';
        store.syncTasks.set(reservaId, {
          ...task,
          estado: nextState,
          intentos: nextAttempts,
          ultimoErrorMensaje: params.errorMensaje,
        });
        return nextState;
      }),
      markConnectionRequiresReconnection: vi.fn(
        async (conexionId: string, errorCode: string) => {
          let connection = store.findConnectionById(conexionId);
          if (!connection) {
            return;
          }
          store.connections.set(connection.usuarioId, {
            ...connection,
            estado: 'RECONEXION_REQUERIDA',
            ultimoError: errorCode,
          });
          for (let [reservaId, task] of store.syncTasks) {
            let reservation = store.reservations.get(reservaId);
            if (
              reservation?.usuarioId === connection.usuarioId &&
              task.estado === 'PENDIENTE'
            ) {
              store.syncTasks.set(reservaId, {
                ...task,
                estado: 'RECONEXION_REQUERIDA',
              });
            }
          }
        }
      ),
      resetSyncTaskForManualRetry: vi.fn(
        async (reservaId: string, usuarioId: string) => {
          let reservation = store.reservations.get(reservaId);
          let connection = store.connections.get(usuarioId);
          if (
            !reservation ||
            reservation.usuarioId !== usuarioId ||
            connection?.estado !== 'CONECTADA'
          ) {
            return false;
          }
          let task = store.syncTasks.get(reservaId);
          store.syncTasks.set(reservaId, {
            estado: 'PENDIENTE',
            intentos: 0,
            version: (task?.version || 0) + 1,
            eventoExiste: task?.eventoExiste || false,
            sincronizadoEn: null,
            ultimoErrorMensaje: null,
          });
          return true;
        }
      ),
      findStudentReservationsWithSyncStatus: vi.fn(
        async (usuarioId: string): Promise<StudentReservationViewRow[]> =>
          [...store.reservations.values()]
            .filter((reservation) => reservation.usuarioId === usuarioId)
            .map((reservation) => {
              let task = store.syncTasks.get(reservation.reservaId);
              return {
                reservaId: reservation.reservaId,
                espacioId: 'f0000000-0000-4fff-ffff-000000000001',
                espacioCodigo: reservation.espacioCodigo,
                espacioNombre: reservation.espacioNombre,
                ubicacionEvento: reservation.ubicacionTexto,
                disciplinaNombre: reservation.disciplinaNombre,
                estadoReserva: reservation.estadoReserva,
                fechaInicio: reservation.fechaInicio,
                fechaFin: reservation.fechaFin,
                fechaLocal: '2026-12-10',
                horaInicioLocal: '10:00',
                horaFinLocal: '11:00',
                sincronizacionId: task ? `sync-${reservation.reservaId}` : null,
                googleEventId: task
                  ? GoogleCalendarLinksHelper.buildDeterministicGoogleEventId(
                      reservation.reservaId
                    )
                  : null,
                estadoSincronizacion: task?.estado || null,
                textoUi: null,
                intentos: task?.intentos ?? null,
                ultimoErrorMensaje: task?.ultimoErrorMensaje || null,
                sincronizadoEn: task?.sincronizadoEn || null,
              };
            })
      ),
      findReservationForCalendarExport: vi.fn(async (reservaId: string) => {
        let reservation = store.reservations.get(reservaId);
        if (!reservation) {
          return null;
        }
        return {
          reservaId: reservation.reservaId,
          espacioCodigo: reservation.espacioCodigo,
          espacioNombre: reservation.espacioNombre,
          ubicacionTexto: reservation.ubicacionTexto,
          disciplinaNombre: reservation.disciplinaNombre,
          fechaInicio: reservation.fechaInicio,
          fechaFin: reservation.fechaFin,
        };
      }),
    };
    return query as unknown as MockedCalendarQuery;
  }

  /**
   * Equivalente en memoria del JOIN `sincronizaciones_calendario` + `reservas` + `conexiones_google`.
   */
  public buildOutboxTask(reservaId: string): PendingOutboxTaskRow | null {
    let task = this.syncTasks.get(reservaId);
    let reservation = this.reservations.get(reservaId);
    if (!task || !reservation) {
      return null;
    }
    let connection = this.connections.get(reservation.usuarioId);
    if (!connection) {
      return null;
    }
    return {
      sincronizacionId: `sync-${reservaId}`,
      reservaId,
      usuarioId: reservation.usuarioId,
      conexionId: connection.id,
      googleEventId:
        GoogleCalendarLinksHelper.buildDeterministicGoogleEventId(reservaId),
      accion:
        reservation.estadoReserva === 'CANCELADA'
          ? 'ELIMINAR'
          : task.eventoExiste
            ? 'ACTUALIZAR'
            : 'CREAR',
      estadoSincronizacion: task.estado,
      eventoExiste: task.eventoExiste,
      intentos: task.intentos,
      version: task.version,
      tituloEvento: `Cita UNAL-SPACE: ${reservation.espacioNombre}`,
      ubicacionEvento: reservation.ubicacionTexto,
      inicioEvento: reservation.fechaInicio,
      finEvento: reservation.fechaFin,
      zonaHoraria: 'America/Bogota',
      estadoReserva: reservation.estadoReserva,
      espacioCodigo: reservation.espacioCodigo,
      espacioNombre: reservation.espacioNombre,
      disciplinaNombre: reservation.disciplinaNombre,
      calendarioId: connection.calendarioId,
      refreshTokenCifrado: connection.refreshTokenCifrado,
      claveVersion: connection.claveVersion,
      estadoConexion: connection.estado,
    };
  }
}

/**
 * Gateway de Google simulado: nunca sale a la red y permite inspeccionar cada llamada.
 */
export function buildFakeGoogleGateway(): GoogleCalendarExternalGateway & {
  [K in keyof GoogleCalendarExternalGateway]: ReturnType<typeof vi.fn>;
} {
  return {
    generateAuthorizationUrl: vi.fn(
      ({ stateToken, codeChallenge }: { stateToken: string; codeChallenge: string }) =>
        `https://accounts.google.com/o/oauth2/v2/auth?state=${encodeURIComponent(stateToken)}&code_challenge=${codeChallenge}&code_challenge_method=S256`
    ),
    exchangeAuthorizationCode: vi.fn(async () => ({
      refreshToken: SIMULATED_REFRESH_TOKEN,
      accessToken: SIMULATED_ACCESS_TOKEN,
      grantedScopes: [
        'https://www.googleapis.com/auth/calendar.app.created',
        'openid',
        'email',
      ],
      googleEmail: STUDENT_A.correo,
    })),
    ensureSecondaryCalendar: vi.fn(async () => SECONDARY_CALENDAR_ID),
    insertOrConfirmEvent: vi.fn(async () => ({ httpStatus: 200 })),
    patchOrRecreateEvent: vi.fn(async () => ({ httpStatus: 200 })),
    deleteEventIdempotent: vi.fn(async () => ({ httpStatus: 204 })),
    revokeRefreshToken: vi.fn(async () => undefined),
  } as any;
}

/** Repositorio simulado: misma forma que `GoogleCalendarQuery`, pero cada método es un `vi.fn()` inspeccionable. */
export type MockedCalendarQuery = {
  [K in keyof GoogleCalendarQuery]: Mock;
};

/** Respuesta HTTP de prueba cuyo cuerpo JSON se puede inspeccionar libremente. */
export type TestHttpResponse = Omit<Response, 'json'> & {
  json(): Promise<any>;
};

export interface CalendarIntegrationHarness {
  baseUrl: string;
  store: InMemoryGoogleCalendarStore;
  gateway: ReturnType<typeof buildFakeGoogleGateway>;
  query: MockedCalendarQuery;
  service: GoogleCalendarService;
  tokenCipher: TokenCipherService;
  app: Express;
  tokenFor: (user: InstitutionalUserPayload) => string;
  request: (
    method: string,
    path: string,
    options?: { token?: string; headers?: Record<string, string> }
  ) => Promise<TestHttpResponse>;
  close: () => Promise<void>;
}

/**
 * Levanta una aplicación Express real (puerto efímero) con el router de Google Calendar montado igual que en `server.ts`.
 */
export async function startCalendarIntegrationHarness(): Promise<CalendarIntegrationHarness> {
  let store = new InMemoryGoogleCalendarStore();
  let gateway = buildFakeGoogleGateway();
  let query = store.buildQuery();
  let tokenCipher = new TokenCipherService(
    TokenCipherService.generateRandomKeyHex(),
    1
  );
  let configuration = GoogleApiConfigService.loadConfiguration({
    GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI:
      'http://localhost:3001/api/google-calendar/oauth/callback',
    GOOGLE_SCOPES:
      'https://www.googleapis.com/auth/calendar.app.created openid email',
    GOOGLE_SYNC_MAX_RETRIES: '3',
    GOOGLE_SYNC_BASE_RETRY_SECONDS: '30',
    FRONTEND_APP_URL: 'http://localhost:5173',
  });

  let service = new GoogleCalendarService({
    calendarQuery: query as unknown as GoogleCalendarQuery,
    calendarGateway: gateway,
    tokenCipher,
    configurationProvider: () => configuration,
  });

  let app = express();
  app.use(express.json());
  app.use(GlobalErrorHandler.enforceGatewayTimeout);
  app.use('/api/google-calendar', new GoogleCalendarController(service).router);
  app.use(GlobalErrorHandler.handleError);

  let server: Server = await new Promise((resolve) => {
    let listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  let { port } = server.address() as AddressInfo;
  let baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    store,
    gateway,
    query,
    service,
    tokenCipher,
    app,
    tokenFor: (user) => JwtAuthMiddleware.generateInstitutionalToken(user),
    request: (method, path, options = {}) =>
      fetch(`${baseUrl}${path}`, {
        method,
        redirect: 'manual',
        headers: {
          ...(options.token
            ? { Authorization: `Bearer ${options.token}` }
            : {}),
          ...(options.headers || {}),
        },
      }),
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

/**
 * Extrae el parámetro `state` firmado de la URL de autorización de Google.
 */
export function extractStateFromAuthorizationUrl(authorizationUrl: string): string {
  return new URL(authorizationUrl).searchParams.get('state') || '';
}
