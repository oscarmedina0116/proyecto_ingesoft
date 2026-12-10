import { describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_CONNECTED_STATUS_TEXT,
  GOOGLE_DISCONNECTED_STATUS_TEXT,
  GOOGLE_PERMISSION_DENIED_MESSAGE,
  GOOGLE_RECONNECT_REQUIRED_MESSAGE,
  GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT,
  GOOGLE_SYNC_COMPLETED_TEXT,
  GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
  GOOGLE_SYNC_FAILED_TEXT,
  GOOGLE_SYNC_PENDING_TEXT,
} from '../../shared/constants/app-constants';
import { GoogleApiConfigService } from '../../shared/config/google-api-config';
import { TokenCipherService } from '../../shared/security/token-cipher';
import {
  classifyGoogleApiError,
  GoogleCalendarExternalGateway,
} from './google-calendar.gateway';
import { GoogleCalendarLinksHelper } from './google-calendar-links.helper';
import {
  GoogleCalendarQuery,
  PendingOutboxTaskRow,
  StoredGoogleConnectionRow,
} from './google-calendar.query';
import { GoogleCalendarService } from './google-calendar.service';

describe('[HU-003 / SCRUM-5 / REQ-03] Sincronización de Citas con Google Calendar — 10 Escenarios y Pruebas de Verificación', () => {
  const TEST_USER_ID = 'c0000000-0000-4ccc-cccc-000000000001';
  const TEST_RESERVA_ID = 'd0000000-0000-4ddd-dddd-000000000042';
  const TEST_CONEXION_ID = 'e0000000-0000-4eee-eeee-000000000001';
  const TEST_SYNC_ID = 'f0000000-0000-4fff-ffff-000000000001';
  const TEST_ENCRYPTION_KEY = TokenCipherService.generateRandomKeyHex();

  function createTestHarness() {
    let tokenCipher = new TokenCipherService(TEST_ENCRYPTION_KEY, 1);
    let testConfig = GoogleApiConfigService.loadConfiguration({
      GOOGLE_CLIENT_ID: '123456-unalspace.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'GOCSPX-unalspace-secret-test',
      GOOGLE_REDIRECT_URI:
        'http://localhost:3001/api/google-calendar/oauth/callback',
      GOOGLE_SCOPES:
        'https://www.googleapis.com/auth/calendar.app.created openid email',
      GOOGLE_SYNC_MAX_RETRIES: '3',
      GOOGLE_SYNC_BASE_RETRY_SECONDS: '30',
      FRONTEND_APP_URL: 'http://localhost:5173',
    });

    let storedConnection: StoredGoogleConnectionRow | null = null;
    let storedLogs: Array<Record<string, any>> = [];
    let currentOutboxTask: PendingOutboxTaskRow | null = null;

    let mockQuery = {
      findConnectionByUserId: vi.fn(async () => storedConnection),
      upsertActiveConnection: vi.fn(async (params) => {
        storedConnection = {
          id: TEST_CONEXION_ID,
          usuarioId: params.usuarioId,
          googleEmail: params.googleEmail,
          calendarioId: params.calendarioId,
          refreshTokenCifrado: params.refreshTokenCifrado,
          claveVersion: params.claveVersion,
          scopesOtorgados: params.scopesOtorgados,
          estado: 'CONECTADA',
          conectadoEn: new Date('2026-12-08T15:00:00Z'),
          desconectadoEn: null,
          ultimoError: null,
        };
        return storedConnection;
      }),
      enqueueFutureReservationsOnConnect: vi.fn(async () => 2),
      executeDisconnectFunction: vi.fn(async () => {
        if (storedConnection) {
          storedConnection = {
            ...storedConnection,
            estado: 'DESCONECTADA',
            refreshTokenCifrado: null,
            desconectadoEn: new Date(),
          };
        }
      }),
      findOutboxTaskByReservationId: vi.fn(async () => currentOutboxTask),
      fetchDuePendingOutboxTasks: vi.fn(async () =>
        currentOutboxTask && currentOutboxTask.estadoSincronizacion === 'PENDIENTE'
          ? [currentOutboxTask]
          : []
      ),
      insertSynchronizationLog: vi.fn(async (logEntry) => {
        storedLogs.push(logEntry);
      }),
      markOutboxTaskSynchronized: vi.fn(async (params) => {
        if (
          currentOutboxTask &&
          currentOutboxTask.version === params.expectedVersion
        ) {
          currentOutboxTask = {
            ...currentOutboxTask,
            estadoSincronizacion: 'SINCRONIZADA',
            eventoExiste: params.accionEjecutada !== 'ELIMINAR',
            intentos: currentOutboxTask.intentos + 1,
          };
          return true;
        }
        return false;
      }),
      scheduleRetryOrMarkFailed: vi.fn(async (params) => {
        let nextAttempts = params.currentAttempts + 1;
        let nextState: 'ERROR' | 'PENDIENTE' =
          nextAttempts >= params.maxRetries ? 'ERROR' : 'PENDIENTE';
        if (currentOutboxTask) {
          currentOutboxTask = {
            ...currentOutboxTask,
            intentos: nextAttempts,
            estadoSincronizacion: nextState,
          };
        }
        return nextState;
      }),
      markConnectionRequiresReconnection: vi.fn(async (_id, errorCode) => {
        if (storedConnection) {
          storedConnection = {
            ...storedConnection,
            estado: 'RECONEXION_REQUERIDA',
            ultimoError: errorCode,
          };
        }
        if (currentOutboxTask) {
          currentOutboxTask = {
            ...currentOutboxTask,
            estadoSincronizacion: 'RECONEXION_REQUERIDA',
          };
        }
      }),
      resetSyncTaskForManualRetry: vi.fn(async () => {
        if (!storedConnection || storedConnection.estado !== 'CONECTADA') {
          return false;
        }
        if (currentOutboxTask) {
          currentOutboxTask = {
            ...currentOutboxTask,
            estadoSincronizacion: 'PENDIENTE',
            intentos: 0,
          };
        }
        return true;
      }),
      findStudentReservationsWithSyncStatus: vi.fn(async () => []),
      findReservationForCalendarExport: vi.fn(async () => ({
        reservaId: TEST_RESERVA_ID,
        espacioCodigo: 'CON-001',
        espacioNombre: 'Concha Acústica – Cancha Mixta 1',
        ubicacionTexto: 'Edificio 761, Zona Deportiva',
        disciplinaNombre: 'Fútbol Sala',
        fechaInicio: new Date('2026-12-09T10:00:00-05:00'),
        fechaFin: new Date('2026-12-09T11:00:00-05:00'),
      })),
    };

    let mockGateway: GoogleCalendarExternalGateway = {
      generateAuthorizationUrl: vi.fn(
        ({ stateToken, codeChallenge }) =>
          `https://accounts.google.com/o/oauth2/v2/auth?state=${encodeURIComponent(stateToken)}&code_challenge=${codeChallenge}&code_challenge_method=S256`
      ),
      exchangeAuthorizationCode: vi.fn(async () => ({
        refreshToken: '1//0gSimulatedRefreshToken_UNALSpace',
        accessToken: 'ya29.SimulatedAccessToken',
        grantedScopes: [...testConfig.scopes],
        googleEmail: 'carodriguezm@unal.edu.co',
      })),
      ensureSecondaryCalendar: vi.fn(
        async () => 'unal-space-secondary-cal-id@group.calendar.google.com'
      ),
      insertOrConfirmEvent: vi.fn(async () => ({ httpStatus: 200 })),
      patchOrRecreateEvent: vi.fn(async () => ({ httpStatus: 200 })),
      deleteEventIdempotent: vi.fn(async () => ({ httpStatus: 204 })),
      revokeRefreshToken: vi.fn(async () => undefined),
    };

    let service = new GoogleCalendarService({
      calendarQuery: mockQuery as unknown as GoogleCalendarQuery,
      calendarGateway: mockGateway,
      tokenCipher,
      configurationProvider: () => testConfig,
    });

    function seedPendingOutboxTask(
      overrides: Partial<PendingOutboxTaskRow> = {}
    ): PendingOutboxTaskRow {
      let encrypted = tokenCipher.encryptToken(
        '1//0gSimulatedRefreshToken_UNALSpace',
        TEST_USER_ID
      );
      currentOutboxTask = {
        sincronizacionId: TEST_SYNC_ID,
        reservaId: TEST_RESERVA_ID,
        usuarioId: TEST_USER_ID,
        conexionId: TEST_CONEXION_ID,
        googleEventId:
          GoogleCalendarLinksHelper.buildDeterministicGoogleEventId(
            TEST_RESERVA_ID
          ),
        accion: 'CREAR',
        estadoSincronizacion: 'PENDIENTE',
        eventoExiste: false,
        intentos: 0,
        version: 1,
        tituloEvento: 'Cita UNAL-SPACE: Concha Acústica – Cancha Mixta 1',
        ubicacionEvento: 'Edificio 761, Zona Deportiva',
        inicioEvento: new Date('2026-12-09T10:00:00-05:00'),
        finEvento: new Date('2026-12-09T11:00:00-05:00'),
        zonaHoraria: 'America/Bogota',
        estadoReserva: 'CONFIRMADA',
        espacioCodigo: 'CON-001',
        espacioNombre: 'Concha Acústica – Cancha Mixta 1',
        disciplinaNombre: 'Fútbol Sala',
        calendarioId: 'unal-space-secondary-cal-id@group.calendar.google.com',
        refreshTokenCifrado: encrypted.encryptedBuffer,
        claveVersion: encrypted.keyVersion,
        estadoConexion: 'CONECTADA',
        ...overrides,
      };
      return currentOutboxTask;
    }

    return {
      service,
      mockQuery,
      mockGateway,
      tokenCipher,
      storedLogs,
      getStoredConnection: () => storedConnection,
      getCurrentOutboxTask: () => currentOutboxTask,
      seedPendingOutboxTask,
    };
  }

  it('Escenario 1 (CA #1) + Prueba de permisos: conecta cuenta OAuth 2.0 con PKCE, cifra refresh_token, crea calendario secundario "UNAL-SPACE" y reporta "Conectado"', async () => {
    let harness = createTestHarness();

    let authStart = harness.service.initiateOAuthAuthorization(TEST_USER_ID);
    expect(authStart.calendarName).toBe('UNAL-SPACE');
    expect(authStart.authorizationUrl).toContain('code_challenge_method=S256');
    expect(
      GoogleApiConfigService.isMinimumPrivilegeScopeSet(authStart.scopes)
    ).toBe(true);

    let parsedUrl = new URL(authStart.authorizationUrl);
    let signedState = parsedUrl.searchParams.get('state')!;

    let callbackResult = await harness.service.completeOAuthCallback({
      code: 'oauth_auth_code_xyz',
      state: signedState,
    });

    expect(callbackResult.status).toBe('connected');
    expect(callbackResult.redirectUrl).toBe(
      'http://localhost:5173/?googleCalendar=connected'
    );
    expect(harness.mockGateway.ensureSecondaryCalendar).toHaveBeenCalledTimes(1);

    let connectionStatus =
      await harness.service.getConnectionStatusForStudent(TEST_USER_ID);
    expect(connectionStatus.estadoTexto).toBe(GOOGLE_CONNECTED_STATUS_TEXT);
    expect(connectionStatus.googleEmail).toBe('carodriguezm@unal.edu.co');
    expect(connectionStatus.calendarioNombre).toBe('UNAL-SPACE');

    let persistedConnection = harness.getStoredConnection()!;
    expect(Buffer.isBuffer(persistedConnection.refreshTokenCifrado)).toBe(true);
    expect(
      persistedConnection.refreshTokenCifrado!.toString('utf-8')
    ).not.toContain('1//0gSimulatedRefreshToken_UNALSpace');
  });

  it('Escenario 2 (CA #2) + Prueba de zona horaria, privacidad y rendimiento: crea evento en America/Bogota con ID determinista, recordatorio y duracion_ms < 10000', async () => {
    let harness = createTestHarness();
    harness.seedPendingOutboxTask({ accion: 'CREAR', eventoExiste: false });

    let syncFeedback =
      await harness.service.dispatchReservationSyncBestEffort(TEST_RESERVA_ID);

    expect(syncFeedback.estadoSincronizacion).toBe('SINCRONIZADA');
    expect(syncFeedback.textoUi).toBe(GOOGLE_SYNC_COMPLETED_TEXT);
    expect(syncFeedback.googleEventId).toBe('d000000000004ddddddd000000000042');
    expect(syncFeedback.duracionMs).not.toBeNull();
    expect(syncFeedback.duracionMs!).toBeLessThan(10000);

    expect(harness.mockGateway.insertOrConfirmEvent).toHaveBeenCalledWith(
      '1//0gSimulatedRefreshToken_UNALSpace',
      'unal-space-secondary-cal-id@group.calendar.google.com',
      expect.objectContaining({
        eventId: 'd000000000004ddddddd000000000042',
        summary: 'Cita UNAL-SPACE: Concha Acústica – Cancha Mixta 1',
        location: 'Edificio 761, Zona Deportiva',
        startDateTimeRfc3339: '2026-12-09T10:00:00-05:00',
        endDateTimeRfc3339: '2026-12-09T11:00:00-05:00',
        timeZone: 'America/Bogota',
        reminderMinutes: 30,
      })
    );

    let sentEventPayload = (harness.mockGateway.insertOrConfirmEvent as any).mock
      .calls[0][2];
    expect(sentEventPayload.description).not.toContain('@unal.edu.co');
    expect(harness.storedLogs[0].exitoso).toBe(true);
  });

  it('Escenario 3 (CA #3) y Escenario 4 (CA #4): reprogramar actualiza el mismo google_event_id sin duplicar y cancelar elimina el evento', async () => {
    let harness = createTestHarness();
    harness.seedPendingOutboxTask({
      accion: 'ACTUALIZAR',
      eventoExiste: true,
      inicioEvento: new Date('2026-12-09T14:00:00-05:00'),
      finEvento: new Date('2026-12-09T15:00:00-05:00'),
    });

    let rescheduleFeedback =
      await harness.service.dispatchReservationSyncBestEffort(TEST_RESERVA_ID);
    expect(rescheduleFeedback.estadoSincronizacion).toBe('SINCRONIZADA');
    expect(harness.mockGateway.patchOrRecreateEvent).toHaveBeenCalledWith(
      '1//0gSimulatedRefreshToken_UNALSpace',
      'unal-space-secondary-cal-id@group.calendar.google.com',
      expect.objectContaining({
        eventId: 'd000000000004ddddddd000000000042',
        startDateTimeRfc3339: '2026-12-09T14:00:00-05:00',
        endDateTimeRfc3339: '2026-12-09T15:00:00-05:00',
      })
    );

    harness.seedPendingOutboxTask({
      accion: 'ELIMINAR',
      eventoExiste: true,
      estadoReserva: 'CANCELADA',
    });

    let cancelFeedback =
      await harness.service.dispatchReservationSyncBestEffort(TEST_RESERVA_ID);
    expect(cancelFeedback.estadoSincronizacion).toBe('SINCRONIZADA');
    expect(harness.mockGateway.deleteEventIdempotent).toHaveBeenCalledWith(
      '1//0gSimulatedRefreshToken_UNALSpace',
      'unal-space-secondary-cal-id@group.calendar.google.com',
      'd000000000004ddddddd000000000042'
    );
  });

  it('Escenario 5 (CA #5): desconectar revoca el token en Google, limpia refresh_token_cifrado y muestra "No conectado"', async () => {
    let harness = createTestHarness();
    let encrypted = harness.tokenCipher.encryptToken(
      '1//0gTokenToRevoke',
      TEST_USER_ID
    );
    await harness.mockQuery.upsertActiveConnection({
      usuarioId: TEST_USER_ID,
      googleEmail: 'carodriguezm@unal.edu.co',
      calendarioId: 'cal-unal-space',
      refreshTokenCifrado: encrypted.encryptedBuffer,
      claveVersion: encrypted.keyVersion,
      scopesOtorgados: ['https://www.googleapis.com/auth/calendar.app.created'],
    });

    let statusAfterDisconnect =
      await harness.service.disconnectStudentGoogleAccount(TEST_USER_ID);

    expect(harness.mockGateway.revokeRefreshToken).toHaveBeenCalledWith(
      '1//0gTokenToRevoke'
    );
    expect(harness.mockQuery.executeDisconnectFunction).toHaveBeenCalledWith(
      TEST_USER_ID
    );
    expect(statusAfterDisconnect.estadoTexto).toBe(
      GOOGLE_DISCONNECTED_STATUS_TEXT
    );
    expect(harness.getStoredConnection()?.refreshTokenCifrado).toBeNull();
  });

  it('Escenario 6 (CA #6): genera enlace precargado de Google Calendar y archivo universal .ics (RFC 5545) sin requerir cuenta conectada', async () => {
    let harness = createTestHarness();

    let templateUrl = GoogleCalendarLinksHelper.buildGoogleCalendarTemplateUrl({
      reservaId: TEST_RESERVA_ID,
      espacioNombre: 'Concha Acústica – Cancha Mixta 1',
      espacioCodigo: 'CON-001',
      ubicacionTexto: 'Edificio 761, Zona Deportiva',
      disciplinaNombre: 'Fútbol Sala',
      fechaInicio: '2026-12-09T10:00:00-05:00',
      fechaFin: '2026-12-09T11:00:00-05:00',
    });

    expect(templateUrl).toContain('calendar.google.com/calendar/render');
    expect(templateUrl).toContain('action=TEMPLATE');
    expect(templateUrl).toContain('ctz=America%2FBogota');
    expect(templateUrl).toContain('20261209T150000Z%2F20261209T160000Z');

    let icsFile =
      await harness.service.generateReservationIcsFile(TEST_RESERVA_ID);
    expect(icsFile.fileName).toBe('cita-unal-space-con-001-d0000000.ics');
    expect(icsFile.icsContent).toContain('BEGIN:VCALENDAR\r\n');
    expect(icsFile.icsContent).toContain(
      'UID:d000000000004ddddddd000000000042@unalspace.unal.edu.co\r\n'
    );
    expect(icsFile.icsContent).toContain('TRIGGER:-PT30M\r\n');
    expect(icsFile.icsContent).toContain('END:VCALENDAR\r\n');
  });

  it('Escenario 7 (Error #1) y Escenario 8 (Error #2): maneja permisos denegados (access_denied) y acceso revocado (401 / invalid_grant -> "Reconexión requerida")', async () => {
    let harness = createTestHarness();

    let deniedCallback = await harness.service.completeOAuthCallback({
      error: 'access_denied',
    });
    expect(deniedCallback.status).toBe('denied');
    expect(deniedCallback.message).toBe(GOOGLE_PERMISSION_DENIED_MESSAGE);
    expect(deniedCallback.redirectUrl).toBe(
      'http://localhost:5173/?googleCalendar=denied'
    );

    harness.seedPendingOutboxTask({ accion: 'CREAR' });
    (harness.mockGateway.insertOrConfirmEvent as any).mockRejectedValueOnce({
      response: {
        status: 401,
        data: { error: 'invalid_grant' },
      },
      message: 'Token has been expired or revoked (1//secretTokenMustNotLeak)',
    });

    let revokedFeedback =
      await harness.service.dispatchReservationSyncBestEffort(TEST_RESERVA_ID);

    expect(revokedFeedback.estadoSincronizacion).toBe('RECONEXION_REQUERIDA');
    expect(revokedFeedback.textoUi).toBe(GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT);
    expect(revokedFeedback.advertenciaToast).toBe(
      GOOGLE_RECONNECT_REQUIRED_MESSAGE
    );
    expect(harness.storedLogs[0].mensaje).not.toContain(
      '1//secretTokenMustNotLeak'
    );
  });

  it('Escenario 9 (Errores #3, #4 y #6) + Prueba de independencia: ante caída 503 o cuota 429 programa backoff exponencial ("Sincronización pendiente"), pasa a "No sincronizada con Google Calendar" al agotar reintentos y permite "Reintentar"', async () => {
    let harness = createTestHarness();

    // 1. Fallo de red / 503 -> Toast Error #3 + estado PENDIENTE
    harness.seedPendingOutboxTask({ accion: 'CREAR', intentos: 0 });
    (harness.mockGateway.insertOrConfirmEvent as any).mockRejectedValueOnce({
      status: 503,
      message: 'Service Unavailable',
    });

    let firstAttempt =
      await harness.service.dispatchReservationSyncBestEffort(TEST_RESERVA_ID);
    expect(firstAttempt.estadoSincronizacion).toBe('PENDIENTE');
    expect(firstAttempt.textoUi).toBe(GOOGLE_SYNC_PENDING_TEXT);
    expect(firstAttempt.advertenciaToast).toBe(
      GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE
    );

    // 2. Cuota excedida 429 -> estado PENDIENTE sin error de código
    (harness.mockGateway.insertOrConfirmEvent as any).mockRejectedValueOnce({
      status: 429,
      errors: [{ reason: 'rateLimitExceeded' }],
      message: 'Rate Limit Exceeded',
    });

    let secondAttempt =
      await harness.service.dispatchReservationSyncBestEffort(TEST_RESERVA_ID);
    expect(secondAttempt.estadoSincronizacion).toBe('PENDIENTE');
    expect(secondAttempt.textoUi).toBe(GOOGLE_SYNC_PENDING_TEXT);

    // 3. Tercer fallo consecutivo (maxRetries = 3) -> pasa a ERROR ("No sincronizada con Google Calendar")
    (harness.mockGateway.insertOrConfirmEvent as any).mockRejectedValueOnce({
      code: 'ETIMEDOUT',
      message: 'Connection timed out',
    });

    let exhaustedAttempt =
      await harness.service.dispatchReservationSyncBestEffort(TEST_RESERVA_ID);
    expect(exhaustedAttempt.estadoSincronizacion).toBe('ERROR');
    expect(exhaustedAttempt.textoUi).toBe(GOOGLE_SYNC_FAILED_TEXT);

    // 4. Botón manual "Reintentar" cuando Google vuelve a estar disponible -> SINCRONIZADA
    await harness.mockQuery.upsertActiveConnection({
      usuarioId: TEST_USER_ID,
      googleEmail: 'carodriguezm@unal.edu.co',
      calendarioId: 'unal-space-secondary-cal-id@group.calendar.google.com',
      refreshTokenCifrado: harness.getCurrentOutboxTask()!.refreshTokenCifrado!,
      claveVersion: 1,
      scopesOtorgados: ['https://www.googleapis.com/auth/calendar.app.created'],
    });

    let manualRetryResult =
      await harness.service.retryReservationSynchronization(
        TEST_RESERVA_ID,
        TEST_USER_ID
      );
    expect(manualRetryResult.estadoSincronizacion).toBe('SINCRONIZADA');
    expect(manualRetryResult.textoUi).toBe(GOOGLE_SYNC_COMPLETED_TEXT);
  });

  it('Escenario 10 (Error #5) + Prueba de idempotencia: clasifica correctamente 404/410, 409, 403 rateLimitExceeded y 401 invalid_grant', () => {
    expect(classifyGoogleApiError({ status: 404 }).category).toBe('NOT_FOUND');
    expect(classifyGoogleApiError({ status: 410 }).category).toBe('NOT_FOUND');
    expect(classifyGoogleApiError({ status: 409 }).category).toBe('CONFLICT');
    expect(
      classifyGoogleApiError({
        status: 403,
        errors: [{ reason: 'userRateLimitExceeded' }],
      }).category
    ).toBe('RATE_LIMIT');
    expect(
      classifyGoogleApiError({
        response: { status: 400, data: { error: 'invalid_grant' } },
      }).category
    ).toBe('AUTH_REVOKED');
  });
});
