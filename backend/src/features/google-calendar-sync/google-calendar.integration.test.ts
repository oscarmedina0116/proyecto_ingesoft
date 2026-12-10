import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GOOGLE_CONNECTED_STATUS_TEXT,
  GOOGLE_DISCONNECTED_STATUS_TEXT,
  GOOGLE_RECONNECT_REQUIRED_MESSAGE,
  GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT,
} from '../../shared/constants/app-constants';
import {
  buildReservation,
  CalendarIntegrationHarness,
  extractStateFromAuthorizationUrl,
  SECONDARY_CALENDAR_ID,
  SIMULATED_REFRESH_TOKEN,
  startCalendarIntegrationHarness,
  STUDENT_A,
} from './test-support/google-calendar-test-harness';

/**
 * [T08 / SCRUM-13] Pruebas de integración del slice `google-calendar-sync` (REQ-03 / HU-003 / T07).
 * Se ejercita la API HTTP real (Express + JWT + controlador + servicio + cifrador AES-256-GCM)
 * contra un repositorio en memoria y un gateway de Google simulado, sin PostgreSQL ni red externa.
 */
describe('[T08 / SCRUM-13] Integración HTTP — agendamiento automático en Google Calendar', () => {
  const RESERVA_FUTURA_1 = '10000000-0000-4000-8000-000000000001';
  const RESERVA_FUTURA_2 = '10000000-0000-4000-8000-000000000002';
  const RESERVA_PASADA = '10000000-0000-4000-8000-000000000003';
  const RESERVA_CANCELADA = '10000000-0000-4000-8000-000000000004';

  let harness: CalendarIntegrationHarness;
  let studentToken: string;

  beforeEach(async () => {
    harness = await startCalendarIntegrationHarness();
    studentToken = harness.tokenFor(STUDENT_A);
    harness.store.addReservation(
      buildReservation(RESERVA_FUTURA_1, STUDENT_A.usuarioId, 24)
    );
    harness.store.addReservation(
      buildReservation(RESERVA_FUTURA_2, STUDENT_A.usuarioId, 48, {
        espacioCodigo: 'TEN-001',
        espacioNombre: 'Cancha de Tenis 1',
        disciplinaNombre: 'Tenis de Campo',
      })
    );
    harness.store.addReservation(
      buildReservation(RESERVA_PASADA, STUDENT_A.usuarioId, -48)
    );
    harness.store.addReservation(
      buildReservation(RESERVA_CANCELADA, STUDENT_A.usuarioId, 72, {
        estadoReserva: 'CANCELADA',
      })
    );
  });

  afterEach(async () => {
    await harness.close();
  });

  async function connectGoogleAccountThroughHttp(): Promise<void> {
    let authorizeResponse = await harness.request(
      'POST',
      '/api/google-calendar/oauth/authorize',
      { token: studentToken }
    );
    let authorizeBody = await authorizeResponse.json();
    let stateToken = extractStateFromAuthorizationUrl(
      authorizeBody.data.authorizationUrl
    );

    let callbackResponse = await harness.request(
      'GET',
      `/api/google-calendar/oauth/callback?code=4%2F0AUTH_CODE&state=${encodeURIComponent(stateToken)}`
    );
    expect(callbackResponse.status).toBe(302);
    expect(callbackResponse.headers.get('location')).toBe(
      'http://localhost:5173/?googleCalendar=connected'
    );
  }

  it('GET /status responde "No conectado" con la divulgación de permisos antes de vincular la cuenta', async () => {
    let response = await harness.request('GET', '/api/google-calendar/status', {
      token: studentToken,
    });
    let body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.estadoCodigo).toBe('DESCONECTADA');
    expect(body.data.estadoTexto).toBe(GOOGLE_DISCONNECTED_STATUS_TEXT);
    expect(body.data.oauthConfiguradoEnServidor).toBe(true);
    expect(body.data.scopesSolicitados).toContain(
      'https://www.googleapis.com/auth/calendar.app.created'
    );
  });

  it('flujo OAuth completo: authorize -> callback guarda la conexión cifrada, crea el calendario UNAL-SPACE y encola las citas futuras', async () => {
    let authorizeResponse = await harness.request(
      'POST',
      '/api/google-calendar/oauth/authorize',
      { token: studentToken }
    );
    let authorizeBody = await authorizeResponse.json();

    expect(authorizeResponse.status).toBe(200);
    let authorizationUrl = new URL(authorizeBody.data.authorizationUrl);
    expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe(
      'S256'
    );
    expect(authorizationUrl.searchParams.get('code_challenge')).toMatch(
      /^[A-Za-z0-9_-]{43}$/
    );

    let stateToken = extractStateFromAuthorizationUrl(
      authorizeBody.data.authorizationUrl
    );
    let callbackResponse = await harness.request(
      'GET',
      `/api/google-calendar/oauth/callback?code=4%2F0AUTH_CODE&state=${encodeURIComponent(stateToken)}`
    );
    expect(callbackResponse.status).toBe(302);
    expect(callbackResponse.headers.get('location')).toContain(
      'googleCalendar=connected'
    );

    expect(harness.gateway.exchangeAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({ authorizationCode: '4/0AUTH_CODE' })
    );

    let storedConnection = harness.store.connections.get(STUDENT_A.usuarioId)!;
    expect(storedConnection.estado).toBe('CONECTADA');
    expect(storedConnection.calendarioId).toBe(SECONDARY_CALENDAR_ID);
    expect(storedConnection.refreshTokenCifrado).toBeInstanceOf(Buffer);
    expect(
      storedConnection.refreshTokenCifrado!.toString('utf8')
    ).not.toContain(SIMULATED_REFRESH_TOKEN);
    expect(
      harness.tokenCipher.decryptToken(
        storedConnection.refreshTokenCifrado!,
        STUDENT_A.usuarioId
      )
    ).toBe(SIMULATED_REFRESH_TOKEN);

    expect(harness.store.syncTasks.get(RESERVA_FUTURA_1)?.estado).toBe(
      'PENDIENTE'
    );
    expect(harness.store.syncTasks.get(RESERVA_FUTURA_2)?.estado).toBe(
      'PENDIENTE'
    );
    expect(harness.store.syncTasks.has(RESERVA_PASADA)).toBe(false);
    expect(harness.store.syncTasks.has(RESERVA_CANCELADA)).toBe(false);

    let statusResponse = await harness.request(
      'GET',
      '/api/google-calendar/status',
      { token: studentToken }
    );
    let statusBody = await statusResponse.json();
    expect(statusBody.data.estadoTexto).toBe(GOOGLE_CONNECTED_STATUS_TEXT);
    expect(statusBody.data.googleEmail).toBe(STUDENT_A.correo);
  });

  it('callback con access_denied redirige al frontend con googleCalendar=denied sin canjear ningún código', async () => {
    let response = await harness.request(
      'GET',
      '/api/google-calendar/oauth/callback?error=access_denied'
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'http://localhost:5173/?googleCalendar=denied'
    );
    expect(harness.gateway.exchangeAuthorizationCode).not.toHaveBeenCalled();
    expect(harness.store.connections.size).toBe(0);
  });

  it('POST /reservations/schedule-all sin cuenta conectada responde 400 GOOGLE_NOT_CONNECTED', async () => {
    let response = await harness.request(
      'POST',
      '/api/google-calendar/reservations/schedule-all',
      { token: studentToken }
    );
    let body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.errorCode).toBe('GOOGLE_NOT_CONNECTED');
    expect(harness.gateway.insertOrConfirmEvent).not.toHaveBeenCalled();
  });

  it('[T07] "Agendar todas" crea en Google solo las citas activas y futuras y el listado refleja "Sincronizada"', async () => {
    await connectGoogleAccountThroughHttp();

    let listBefore = await (
      await harness.request('GET', '/api/google-calendar/reservations', {
        token: studentToken,
      })
    ).json();
    let schedulableBefore = listBefore.data
      .filter((item: any) => item.puedeAgendarEnGoogle)
      .map((item: any) => item.reservaId)
      .sort();
    expect(schedulableBefore).toEqual([RESERVA_FUTURA_1, RESERVA_FUTURA_2]);

    let response = await harness.request(
      'POST',
      '/api/google-calendar/reservations/schedule-all',
      { token: studentToken }
    );
    let body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({
      totalSincronizadas: 2,
      totalPendientes: 0,
      requiereReconexion: false,
      mensaje: 'Se agendaron 2 cita(s) en tu Google Calendar.',
    });

    expect(harness.gateway.insertOrConfirmEvent).toHaveBeenCalledTimes(2);
    for (let [refreshToken, calendarId, eventPayload] of harness.gateway
      .insertOrConfirmEvent.mock.calls) {
      expect(refreshToken).toBe(SIMULATED_REFRESH_TOKEN);
      expect(calendarId).toBe(SECONDARY_CALENDAR_ID);
      expect(eventPayload.timeZone).toBe('America/Bogota');
      expect(eventPayload.startDateTimeRfc3339).toMatch(/-05:00$/);
      expect(eventPayload.eventId).toMatch(/^[a-v0-9]{5,1024}$/);
    }

    let listAfter = await (
      await harness.request('GET', '/api/google-calendar/reservations', {
        token: studentToken,
      })
    ).json();
    let futureItems = listAfter.data.filter((item: any) =>
      [RESERVA_FUTURA_1, RESERVA_FUTURA_2].includes(item.reservaId)
    );
    expect(futureItems.every((item: any) => item.estadoSincronizacion === 'SINCRONIZADA')).toBe(true);
    expect(futureItems.every((item: any) => item.puedeAgendarEnGoogle === false)).toBe(true);

    let secondClick = await (
      await harness.request(
        'POST',
        '/api/google-calendar/reservations/schedule-all',
        { token: studentToken }
      )
    ).json();
    expect(secondClick.data.mensaje).toBe(
      'Todas tus citas ya están en Google Calendar.'
    );
    expect(harness.gateway.insertOrConfirmEvent).toHaveBeenCalledTimes(2);
  });

  it('[T07] si Google responde 503 las citas quedan "Pendiente" y el botón "Reintentar" las sincroniza después', async () => {
    await connectGoogleAccountThroughHttp();
    harness.gateway.insertOrConfirmEvent.mockRejectedValue({
      response: { status: 503, data: { error: { message: 'Backend Error' } } },
    });

    let bulkBody = await (
      await harness.request(
        'POST',
        '/api/google-calendar/reservations/schedule-all',
        { token: studentToken }
      )
    ).json();
    expect(bulkBody.data.totalSincronizadas).toBe(0);
    expect(bulkBody.data.totalPendientes).toBe(2);
    expect(harness.store.syncTasks.get(RESERVA_FUTURA_1)?.estado).toBe(
      'PENDIENTE'
    );

    harness.gateway.insertOrConfirmEvent.mockResolvedValue({ httpStatus: 200 });
    let retryResponse = await harness.request(
      'POST',
      `/api/google-calendar/reservations/${RESERVA_FUTURA_1}/retry`,
      { token: studentToken }
    );
    let retryBody = await retryResponse.json();

    expect(retryResponse.status).toBe(200);
    expect(retryBody.data.estadoSincronizacion).toBe('SINCRONIZADA');
    expect(harness.store.syncTasks.get(RESERVA_FUTURA_1)?.estado).toBe(
      'SINCRONIZADA'
    );
    expect(harness.store.syncTasks.get(RESERVA_FUTURA_2)?.estado).toBe(
      'PENDIENTE'
    );
  });

  it('[T07] si Google revoca el acceso (401 invalid_grant) la conexión pasa a "Reconexión requerida"', async () => {
    await connectGoogleAccountThroughHttp();
    harness.gateway.insertOrConfirmEvent.mockRejectedValue({
      response: {
        status: 400,
        data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
      },
    });

    let bulkBody = await (
      await harness.request(
        'POST',
        '/api/google-calendar/reservations/schedule-all',
        { token: studentToken }
      )
    ).json();

    expect(bulkBody.data.requiereReconexion).toBe(true);
    expect(bulkBody.data.mensaje).toBe(GOOGLE_RECONNECT_REQUIRED_MESSAGE);

    let statusBody = await (
      await harness.request('GET', '/api/google-calendar/status', {
        token: studentToken,
      })
    ).json();
    expect(statusBody.data.estadoTexto).toBe(
      GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT
    );
  });

  it('POST /disconnect revoca el token en Google, borra el refresh_token y conserva las citas en UNAL-SPACE', async () => {
    await connectGoogleAccountThroughHttp();

    let response = await harness.request(
      'POST',
      '/api/google-calendar/disconnect',
      { token: studentToken }
    );
    let body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.estadoTexto).toBe(GOOGLE_DISCONNECTED_STATUS_TEXT);
    expect(harness.gateway.revokeRefreshToken).toHaveBeenCalledWith(
      SIMULATED_REFRESH_TOKEN
    );
    expect(
      harness.store.connections.get(STUDENT_A.usuarioId)?.refreshTokenCifrado
    ).toBeNull();
    expect(harness.store.reservations.size).toBe(4);

    let scheduleAfterDisconnect = await harness.request(
      'POST',
      '/api/google-calendar/reservations/schedule-all',
      { token: studentToken }
    );
    expect(scheduleAfterDisconnect.status).toBe(400);
  });

  it('GET /reservations/:id/ics descarga un archivo RFC 5545 válido sin necesidad de conectar Google', async () => {
    let response = await harness.request(
      'GET',
      `/api/google-calendar/reservations/${RESERVA_FUTURA_2}/ics`
    );
    let icsContent = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/calendar');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="cita-unal-space-ten-001-10000000.ics"'
    );
    expect(icsContent.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(icsContent).toContain('SUMMARY:Cita UNAL-SPACE: Cancha de Tenis 1');
    expect(icsContent).toContain('BEGIN:VALARM');
    expect(icsContent.trimEnd().endsWith('END:VCALENDAR')).toBe(true);
  });

  it('GET /reservations/:id/ics de una cita inexistente responde 404 RESERVATION_NOT_FOUND', async () => {
    let response = await harness.request(
      'GET',
      '/api/google-calendar/reservations/10000000-0000-4000-8000-0000000000ff/ics'
    );
    let body = await response.json();

    expect(response.status).toBe(404);
    expect(body.errorCode).toBe('RESERVATION_NOT_FOUND');
  });
});
