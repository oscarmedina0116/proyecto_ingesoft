import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  GOOGLE_CONNECTED_STATUS_TEXT,
  GOOGLE_DISCONNECTED_STATUS_TEXT,
  GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT,
  GOOGLE_SYNC_COMPLETED_TEXT,
  GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
  GOOGLE_SYNC_FAILED_TEXT,
  GOOGLE_SYNC_PENDING_TEXT,
} from '../../shared/constants/app-constants';
import { GlobalErrorHandler } from '../../shared/middlewares/error-handler';
import {
  classifyGoogleApiError,
  sanitizeGoogleErrorMessage,
} from './google-calendar.gateway';
import { GoogleCalendarLinksHelper } from './google-calendar-links.helper';
import { GoogleCalendarQuery } from './google-calendar.query';
import { GoogleCalendarService } from './google-calendar.service';
import {
  buildFakeGoogleGateway,
  buildReservation,
  InMemoryGoogleCalendarStore,
  MockedCalendarQuery,
  STUDENT_A,
} from './test-support/google-calendar-test-harness';
import { TokenCipherService } from '../../shared/security/token-cipher';
import { GoogleApiConfigService } from '../../shared/config/google-api-config';

/**
 * [T08 / SCRUM-13] Pruebas unitarias de las piezas puras del slice `google-calendar-sync`
 * que no estaban cubiertas por las pruebas de HU-003 (SCRUM-5) y T07 (SCRUM-12).
 */
describe('[T08 / SCRUM-13] Pruebas unitarias — Google Calendar', () => {
  const RESERVA_ID = '30000000-0000-4000-8000-000000000001';

  function buildService(query: MockedCalendarQuery) {
    return new GoogleCalendarService({
      calendarQuery: query as unknown as GoogleCalendarQuery,
      calendarGateway: buildFakeGoogleGateway(),
      tokenCipher: new TokenCipherService(
        TokenCipherService.generateRandomKeyHex(),
        1
      ),
      configurationProvider: () => GoogleApiConfigService.loadConfiguration({}),
    });
  }

  describe('GoogleCalendarService — etiquetas de estado', () => {
    let service = buildService(new InMemoryGoogleCalendarStore().buildQuery());

    it.each([
      ['SINCRONIZADA', GOOGLE_SYNC_COMPLETED_TEXT],
      ['PENDIENTE', GOOGLE_SYNC_PENDING_TEXT],
      ['ERROR', GOOGLE_SYNC_FAILED_TEXT],
      ['RECONEXION_REQUERIDA', GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT],
    ] as const)('traduce el estado de sincronización %s al texto exacto de HU-003', (state, expected) => {
      expect(service.formatReservationSyncLabel(state)).toBe(expected);
    });

    it('usa el texto de "Agregar a mi calendario" cuando la cita no tiene sincronización automática', () => {
      expect(service.formatReservationSyncLabel('SIN_CONEXION')).toContain(
        'Agregar a mi calendario'
      );
    });

    it.each([
      ['CONECTADA', GOOGLE_CONNECTED_STATUS_TEXT],
      ['RECONEXION_REQUERIDA', GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT],
      ['DESCONECTADA', GOOGLE_DISCONNECTED_STATUS_TEXT],
    ] as const)('traduce el estado de conexión %s a "%s"', (state, expected) => {
      expect(service.formatConnectionStatusLabel(state)).toBe(expected);
    });
  });

  describe('GoogleCalendarService.isReservationSchedulable ([T07] botón "Agendar en Google Calendar")', () => {
    const NOW = new Date('2026-12-10T12:00:00Z');
    const LATER = new Date('2026-12-10T13:00:00Z');

    it.each([
      ['PENDIENTE', LATER, 'PENDIENTE', true],
      ['CONFIRMADA', LATER, 'ERROR', true],
      ['CONFIRMADA', LATER, 'SIN_CONEXION', true],
      ['CONFIRMADA', LATER, 'SINCRONIZADA', false],
      ['CANCELADA', LATER, 'PENDIENTE', false],
      ['FINALIZADA', LATER, 'PENDIENTE', false],
      ['CONFIRMADA', NOW, 'PENDIENTE', false],
    ] as const)(
      'reserva %s que termina %s con sincronización %s -> %s',
      (estadoReserva, fechaFin, syncState, expected) => {
        expect(
          GoogleCalendarService.isReservationSchedulable(
            estadoReserva,
            fechaFin,
            syncState,
            NOW
          )
        ).toBe(expected);
      }
    );
  });

  describe('classifyGoogleApiError — tabla de manejo de respuestas de REQ-03', () => {
    it.each([
      [{ response: { status: 503 } }, 'TRANSIENT_NETWORK_OR_SERVER'],
      [{ response: { status: 500 } }, 'TRANSIENT_NETWORK_OR_SERVER'],
      [{ code: 'ETIMEDOUT', message: 'timeout' }, 'TRANSIENT_NETWORK_OR_SERVER'],
      [{ response: { status: 429 } }, 'RATE_LIMIT'],
      [{ response: { status: 404 } }, 'NOT_FOUND'],
      [{ response: { status: 410 } }, 'NOT_FOUND'],
      [{ response: { status: 409 } }, 'CONFLICT'],
      [{ response: { status: 401 } }, 'AUTH_REVOKED'],
    ])('clasifica %j como %s', (error, expectedCategory) => {
      expect(classifyGoogleApiError(error).category).toBe(expectedCategory);
    });

    it('un 400 que no es invalid_grant es un error permanente (no se reintenta indefinidamente)', () => {
      let classified = classifyGoogleApiError({
        response: {
          status: 400,
          data: { error: { errors: [{ reason: 'invalid' }], message: 'Bad Request' } },
        },
      });
      expect(classified.category).toBe('PERMANENT_ERROR');
      expect(classified.httpStatus).toBe(400);
    });

    it('tolera errores nulos o sin forma conocida sin lanzar excepciones', () => {
      expect(() => classifyGoogleApiError(null)).not.toThrow();
      expect(() => classifyGoogleApiError('texto')).not.toThrow();
    });
  });

  describe('sanitizeGoogleErrorMessage', () => {
    it('redacta access tokens, refresh tokens y cabeceras Bearer', () => {
      let sanitized = sanitizeGoogleErrorMessage(
        'ya29.abc-DEF_123 1//0gXYZ-abc Authorization: Bearer eyJhbGciOi.payload.sig'
      );
      expect(sanitized).toBe(
        '[ACCESS_TOKEN_REDACTED] [REFRESH_TOKEN_REDACTED] Authorization: Bearer [REDACTED]'
      );
    });

    it('limita el mensaje a 500 caracteres y usa un texto por defecto si viene vacío', () => {
      expect(sanitizeGoogleErrorMessage('x'.repeat(2000))).toHaveLength(500);
      expect(sanitizeGoogleErrorMessage('')).toContain('Error desconocido');
    });
  });

  describe('GoogleCalendarLinksHelper', () => {
    it('deriva un google_event_id determinista válido para Google (base32hex) a partir del UUID', () => {
      let eventId =
        GoogleCalendarLinksHelper.buildDeterministicGoogleEventId(RESERVA_ID);
      expect(eventId).toBe('30000000000040008000000000000001');
      expect(eventId).toMatch(/^[a-v0-9]{5,1024}$/);
      expect(
        GoogleCalendarLinksHelper.buildDeterministicGoogleEventId(
          RESERVA_ID.toUpperCase()
        )
      ).toBe(eventId);
    });

    it('rechaza identificadores que no producen un google_event_id válido', () => {
      expect(() =>
        GoogleCalendarLinksHelper.buildDeterministicGoogleEventId('zzz')
      ).toThrow();
      expect(() =>
        GoogleCalendarLinksHelper.buildDeterministicGoogleEventId('')
      ).toThrow();
    });

    it('formatea RFC 3339 en America/Bogota (-05:00), incluso cruzando la medianoche UTC', () => {
      expect(
        GoogleCalendarLinksHelper.formatRfc3339Bogota('2026-12-10T03:30:00Z')
      ).toBe('2026-12-09T22:30:00-05:00');
      expect(
        GoogleCalendarLinksHelper.formatRfc3339Bogota(
          new Date('2026-12-10T05:00:00Z')
        )
      ).toBe('2026-12-10T00:00:00-05:00');
      expect(() =>
        GoogleCalendarLinksHelper.formatRfc3339Bogota('no-es-fecha')
      ).toThrow();
    });

    it('formatea timestamps compactos UTC para .ics y enlaces de plantilla', () => {
      expect(
        GoogleCalendarLinksHelper.formatCompactUtcTimestamp(
          '2026-12-10T15:00:00.000Z'
        )
      ).toBe('20261210T150000Z');
    });

    it('construye el enlace "Agregar a Google Calendar" con fechas, zona horaria y ubicación', () => {
      let templateUrl = new URL(
        GoogleCalendarLinksHelper.buildGoogleCalendarTemplateUrl({
          reservaId: RESERVA_ID,
          espacioNombre: 'Cancha de Tenis 1',
          espacioCodigo: 'TEN-001',
          ubicacionTexto: '',
          disciplinaNombre: 'Tenis',
          fechaInicio: new Date('2026-12-10T15:00:00Z'),
          fechaFin: new Date('2026-12-10T16:00:00Z'),
        })
      );

      expect(templateUrl.origin).toBe('https://calendar.google.com');
      expect(templateUrl.searchParams.get('action')).toBe('TEMPLATE');
      expect(templateUrl.searchParams.get('text')).toBe(
        'Cita UNAL-SPACE: Cancha de Tenis 1'
      );
      expect(templateUrl.searchParams.get('dates')).toBe(
        '20261210T150000Z/20261210T160000Z'
      );
      expect(templateUrl.searchParams.get('ctz')).toBe('America/Bogota');
      expect(templateUrl.searchParams.get('location')).toBe(
        'Campus UNAL Sede Bogotá'
      );
    });

    it('escapa comas, punto y coma y barras invertidas en el .ics (RFC 5545 §3.3.11)', () => {
      let icsContent = GoogleCalendarLinksHelper.buildIcsCalendarFileContent({
        reservaId: RESERVA_ID,
        espacioNombre: 'Cancha 1, Norte; Sector \\ A',
        espacioCodigo: 'CON-001',
        ubicacionTexto: 'Edificio 761',
        disciplinaNombre: 'Fútbol',
        fechaInicio: new Date('2026-12-10T15:00:00Z'),
        fechaFin: new Date('2026-12-10T16:00:00Z'),
      });
      expect(icsContent).toContain(
        'SUMMARY:Cita UNAL-SPACE: Cancha 1\\, Norte\\; Sector \\\\ A'
      );
    });
  });

  describe('Independencia de UNAL-SPACE frente a fallos de Google', () => {
    it('dispatchReservationSyncBestEffort nunca lanza aunque falle la base de datos: deja la cita "Pendiente"', async () => {
      let query = new InMemoryGoogleCalendarStore().buildQuery();
      query.findOutboxTaskByReservationId.mockRejectedValue(
        new Error('ECONNREFUSED')
      );
      let service = buildService(query);

      let feedback = await service.dispatchReservationSyncBestEffort(RESERVA_ID);

      expect(feedback.estadoSincronizacion).toBe('PENDIENTE');
      expect(feedback.advertenciaToast).toBe(
        GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE
      );
    });

    it('dispatchReservationSyncBestEffort informa "SIN_CONEXION" cuando la cita no tiene tarea de sincronización', async () => {
      let service = buildService(new InMemoryGoogleCalendarStore().buildQuery());

      let feedback = await service.dispatchReservationSyncBestEffort(RESERVA_ID);

      expect(feedback.sincronizacionEncolada).toBe(false);
      expect(feedback.estadoSincronizacion).toBe('SIN_CONEXION');
    });

    it('processDuePendingOutboxBatch no ejecuta dos barridos simultáneos', async () => {
      let query = new InMemoryGoogleCalendarStore().buildQuery();
      let releaseFirstBatch: (value: never[]) => void = () => undefined;
      query.fetchDuePendingOutboxTasks.mockImplementationOnce(
        () => new Promise((resolve) => (releaseFirstBatch = resolve))
      );
      let service = buildService(query);

      let firstBatch = service.processDuePendingOutboxBatch();
      let secondBatchCount = await service.processDuePendingOutboxBatch();
      releaseFirstBatch([]);

      expect(secondBatchCount).toBe(0);
      expect(await firstBatch).toBe(0);
      expect(query.fetchDuePendingOutboxTasks).toHaveBeenCalledTimes(1);
    });
  });

  describe('getStudentReservationsWithCalendarSync', () => {
    it('habilita "Reintentar" solo en citas con error o pendientes y arma enlaces .ics relativos', async () => {
      let store = new InMemoryGoogleCalendarStore();
      store.addReservation(buildReservation(RESERVA_ID, STUDENT_A.usuarioId, 24));
      store.syncTasks.set(RESERVA_ID, {
        estado: 'ERROR',
        intentos: 3,
        version: 1,
        eventoExiste: false,
        sincronizadoEn: null,
        ultimoErrorMensaje: '503_server_error',
      });
      let service = buildService(store.buildQuery());

      let [item] = await service.getStudentReservationsWithCalendarSync(
        STUDENT_A.usuarioId
      );

      expect(item.puedeReintentar).toBe(true);
      expect(item.puedeAgendarEnGoogle).toBe(true);
      expect(item.textoSincronizacionUi).toBe(GOOGLE_SYNC_FAILED_TEXT);
      expect(item.icsDownloadUrl).toBe(
        `/api/google-calendar/reservations/${RESERVA_ID}/ics`
      );
    });
  });

  describe('GlobalErrorHandler — errores de validación', () => {
    it('responde 400 VALIDATION_ERROR ante un ZodError en lugar de un 503 de conexión', () => {
      let zodError = (() => {
        try {
          z.object({ reservaId: z.string().uuid('reservaId inválido') }).parse({
            reservaId: 'x',
          });
        } catch (error) {
          return error;
        }
      })();
      let jsonSpy = vi.fn();
      let response: any = {
        headersSent: false,
        status: vi.fn(() => response),
        json: jsonSpy,
      };

      GlobalErrorHandler.handleError(
        zodError,
        { path: '/api/google-calendar/reservations/x/ics', method: 'GET' } as any,
        response,
        vi.fn()
      );

      expect(response.status).toHaveBeenCalledWith(400);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: false,
        errorCode: 'VALIDATION_ERROR',
        message: 'reservaId inválido',
      });
    });
  });
});
