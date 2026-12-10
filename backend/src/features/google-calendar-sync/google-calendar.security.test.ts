import { readFileSync } from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_STUDENT_PAYLOAD,
  JWT_TOKEN_ISSUER,
  resolveJwtSecret,
} from '../../shared/middlewares/auth-jwt';
import { sanitizeGoogleErrorMessage } from './google-calendar.gateway';
import { GoogleCalendarLinksHelper } from './google-calendar-links.helper';
import { OAUTH_STATE_PURPOSE_CLAIM } from './google-calendar.service';
import {
  buildReservation,
  CalendarIntegrationHarness,
  extractStateFromAuthorizationUrl,
  FAKE_GOOGLE_CLIENT_SECRET,
  SIMULATED_ACCESS_TOKEN,
  SIMULATED_REFRESH_TOKEN,
  startCalendarIntegrationHarness,
  STUDENT_A,
  STUDENT_B,
} from './test-support/google-calendar-test-harness';

/**
 * [T08 / SCRUM-13] Pruebas de seguridad del slice `google-calendar-sync` (REQ-03 / HU-003 / T07).
 * Cubren autenticación JWT, protección anti-CSRF del `state` OAuth + PKCE, control de acceso por titular (IDOR),
 * validación de entradas, no exposición de secretos, inyección en archivos `.ics` y uso de SQL parametrizado.
 */
describe('[T08 / SCRUM-13] Seguridad — sincronización y agendamiento en Google Calendar', () => {
  const RESERVA_DE_A = '20000000-0000-4000-8000-00000000000a';
  const RESERVA_DE_B = '20000000-0000-4000-8000-00000000000b';
  // Mismo secreto que usa el servidor (JWT_SECRET o, en pruebas, el aleatorio del proceso).
  const SIGNING_SECRET = resolveJwtSecret();
  const CALLBACK_PATH = '/api/google-calendar/oauth/callback';

  let harness: CalendarIntegrationHarness;

  beforeEach(async () => {
    harness = await startCalendarIntegrationHarness();
    harness.store.addReservation(
      buildReservation(RESERVA_DE_A, STUDENT_A.usuarioId, 24)
    );
    harness.store.addReservation(
      buildReservation(RESERVA_DE_B, STUDENT_B.usuarioId, 24)
    );
  });

  afterEach(async () => {
    await harness.close();
  });

  async function connectStudent(user: typeof STUDENT_A): Promise<void> {
    let authorizeBody = await (
      await harness.request('POST', '/api/google-calendar/oauth/authorize', {
        token: harness.tokenFor(user),
      })
    ).json();
    let stateToken = extractStateFromAuthorizationUrl(
      authorizeBody.data.authorizationUrl
    );
    let callback = await harness.request(
      'GET',
      `${CALLBACK_PATH}?code=4%2F0CODE&state=${encodeURIComponent(stateToken)}`
    );
    expect(callback.headers.get('location')).toContain(
      'googleCalendar=connected'
    );
  }

  function callbackWithState(stateToken: string): Promise<Response> {
    return harness.request(
      'GET',
      `${CALLBACK_PATH}?code=4%2F0CODE&state=${encodeURIComponent(stateToken)}`
    );
  }

  describe('Autenticación JWT institucional', () => {
    it('ignora un JWT firmado con otra clave: nunca actúa en nombre del usuario que dice el token', async () => {
      let forgedToken = jwt.sign(STUDENT_B, 'clave-del-atacante', {
        issuer: JWT_TOKEN_ISSUER,
      });

      await harness.request('GET', '/api/google-calendar/status', {
        token: forgedToken,
      });

      let consultedUserIds = harness.query.findConnectionByUserId.mock.calls.map(
        (call: unknown[]) => call[0]
      );
      expect(consultedUserIds).not.toContain(STUDENT_B.usuarioId);
      expect(consultedUserIds).toEqual([DEFAULT_STUDENT_PAYLOAD.usuarioId]);
    });

    it('ignora un JWT con firma válida pero correo fuera del dominio @unal.edu.co', async () => {
      let outsiderToken = jwt.sign(
        { ...STUDENT_B, correo: 'atacante@gmail.com' },
        SIGNING_SECRET,
        { issuer: JWT_TOKEN_ISSUER }
      );

      await harness.request('POST', '/api/google-calendar/reservations/schedule-all', {
        token: outsiderToken,
      });

      let consultedUserIds = harness.query.findConnectionByUserId.mock.calls.map(
        (call: unknown[]) => call[0]
      );
      expect(consultedUserIds).not.toContain(STUDENT_B.usuarioId);
    });

    it('ignora un JWT institucional expirado', async () => {
      let expiredToken = jwt.sign(
        { ...STUDENT_B, exp: Math.floor(Date.now() / 1000) - 60 },
        SIGNING_SECRET
      );

      await harness.request('GET', '/api/google-calendar/reservations', {
        token: expiredToken,
      });

      expect(
        harness.query.findStudentReservationsWithSyncStatus
      ).not.toHaveBeenCalledWith(STUDENT_B.usuarioId);
    });
  });

  describe('OAuth 2.0 + PKCE: parámetro state anti-CSRF', () => {
    it('rechaza un state con la firma alterada y no canjea el código de Google', async () => {
      let authorizeBody = await (
        await harness.request('POST', '/api/google-calendar/oauth/authorize', {
          token: harness.tokenFor(STUDENT_A),
        })
      ).json();
      let validState = extractStateFromAuthorizationUrl(
        authorizeBody.data.authorizationUrl
      );
      let [header, payload, signature] = validState.split('.');
      let tamperedSignature =
        (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);

      let response = await callbackWithState(
        `${header}.${payload}.${tamperedSignature}`
      );

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(
        'http://localhost:5173/?googleCalendar=error'
      );
      expect(harness.gateway.exchangeAuthorizationCode).not.toHaveBeenCalled();
      expect(harness.store.connections.size).toBe(0);
    });

    it('rechaza un state que cambia el usuarioId para vincular Google a la cuenta de otro estudiante', async () => {
      let authorizeBody = await (
        await harness.request('POST', '/api/google-calendar/oauth/authorize', {
          token: harness.tokenFor(STUDENT_A),
        })
      ).json();
      let [header, payload, signature] = extractStateFromAuthorizationUrl(
        authorizeBody.data.authorizationUrl
      ).split('.');
      let decodedPayload = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8')
      );
      let hijackedPayload = Buffer.from(
        JSON.stringify({ ...decodedPayload, usuarioId: STUDENT_B.usuarioId })
      ).toString('base64url');

      let response = await callbackWithState(
        `${header}.${hijackedPayload}.${signature}`
      );

      expect(response.headers.get('location')).toContain('googleCalendar=error');
      expect(harness.gateway.exchangeAuthorizationCode).not.toHaveBeenCalled();
      expect(harness.store.connections.has(STUDENT_B.usuarioId)).toBe(false);
    });

    it('rechaza un state expirado (vigencia de 10 minutos)', async () => {
      let expiredState = jwt.sign(
        {
          usuarioId: STUDENT_A.usuarioId,
          codeVerifier: 'verifier-de-prueba',
          nonce: 'abc',
          purpose: OAUTH_STATE_PURPOSE_CLAIM,
          exp: Math.floor(Date.now() / 1000) - 1,
        },
        SIGNING_SECRET
      );

      let response = await callbackWithState(expiredState);

      expect(response.headers.get('location')).toContain('googleCalendar=error');
      expect(harness.gateway.exchangeAuthorizationCode).not.toHaveBeenCalled();
    });

    it('rechaza usar el JWT de sesión institucional como state (falta el propósito OAuth y el codeVerifier)', async () => {
      let response = await callbackWithState(harness.tokenFor(STUDENT_A));

      expect(response.headers.get('location')).toContain('googleCalendar=error');
      expect(harness.gateway.exchangeAuthorizationCode).not.toHaveBeenCalled();
    });

    it('rechaza un state con otro propósito aunque esté firmado con la clave correcta', async () => {
      let wrongPurposeState = jwt.sign(
        {
          usuarioId: STUDENT_A.usuarioId,
          codeVerifier: 'verifier-de-prueba',
          nonce: 'abc',
          purpose: 'OTRO_PROPOSITO',
        },
        SIGNING_SECRET,
        { expiresIn: '10m' }
      );

      let response = await callbackWithState(wrongPurposeState);

      expect(response.headers.get('location')).toContain('googleCalendar=error');
      expect(harness.gateway.exchangeAuthorizationCode).not.toHaveBeenCalled();
    });

    it('envía al canje el mismo codeVerifier PKCE cuyo SHA-256 se publicó como code_challenge', async () => {
      let authorizeBody = await (
        await harness.request('POST', '/api/google-calendar/oauth/authorize', {
          token: harness.tokenFor(STUDENT_A),
        })
      ).json();
      let authorizationUrl = new URL(authorizeBody.data.authorizationUrl);
      let publishedChallenge = authorizationUrl.searchParams.get('code_challenge');

      await callbackWithState(authorizationUrl.searchParams.get('state')!);

      let { codeVerifier } =
        harness.gateway.exchangeAuthorizationCode.mock.calls[0][0];
      let crypto = await import('crypto');
      let recomputedChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');
      expect(recomputedChallenge).toBe(publishedChallenge);
      expect(authorizationUrl.toString()).not.toContain(codeVerifier);
    });

    it('no permite redirecciones abiertas: el callback siempre vuelve al FRONTEND_APP_URL configurado', async () => {
      let response = await harness.request(
        'GET',
        `${CALLBACK_PATH}?error=access_denied&redirect_uri=https%3A%2F%2Fevil.example.com&next=https%3A%2F%2Fevil.example.com`
      );

      let location = response.headers.get('location') || '';
      expect(new URL(location).origin).toBe('http://localhost:5173');
      expect(location).not.toContain('evil.example.com');
    });
  });

  describe('Control de acceso por titular de la cita (IDOR)', () => {
    it('un estudiante no puede reintentar la sincronización de la cita de otro estudiante', async () => {
      await connectStudent(STUDENT_A);
      await connectStudent(STUDENT_B);
      harness.gateway.insertOrConfirmEvent.mockClear();

      let response = await harness.request(
        'POST',
        `/api/google-calendar/reservations/${RESERVA_DE_A}/retry`,
        { token: harness.tokenFor(STUDENT_B) }
      );
      let body = await response.json();

      expect(response.status).toBe(400);
      expect(body.errorCode).toBe('SYNC_RETRY_NOT_AVAILABLE');
      expect(harness.gateway.insertOrConfirmEvent).not.toHaveBeenCalled();
    });

    it('"Agendar todas" y el listado solo tocan las citas del estudiante autenticado', async () => {
      await connectStudent(STUDENT_A);
      await connectStudent(STUDENT_B);

      let listBody = await (
        await harness.request('GET', '/api/google-calendar/reservations', {
          token: harness.tokenFor(STUDENT_B),
        })
      ).json();
      expect(listBody.data.map((item: any) => item.reservaId)).toEqual([
        RESERVA_DE_B,
      ]);

      harness.gateway.insertOrConfirmEvent.mockClear();
      await harness.request('POST', '/api/google-calendar/reservations/schedule-all', {
        token: harness.tokenFor(STUDENT_B),
      });

      let createdEventIds = harness.gateway.insertOrConfirmEvent.mock.calls.map(
        (call: any[]) => call[2].reservaId
      );
      expect(createdEventIds).toEqual([RESERVA_DE_B]);
      expect(harness.store.syncTasks.get(RESERVA_DE_A)?.estado).not.toBe(
        'SINCRONIZADA'
      );
    });

    it('el refresh_token cifrado de un estudiante no se puede descifrar con el contexto de otro (AAD)', async () => {
      await connectStudent(STUDENT_A);
      await connectStudent(STUDENT_B);
      let connectionA = harness.store.connections.get(STUDENT_A.usuarioId)!;
      let connectionB = harness.store.connections.get(STUDENT_B.usuarioId)!;

      // Un atacante con acceso a la BD copia el token cifrado de A en la fila de B.
      harness.store.connections.set(STUDENT_B.usuarioId, {
        ...connectionB,
        refreshTokenCifrado: connectionA.refreshTokenCifrado,
      });
      harness.store.syncTasks.set(RESERVA_DE_B, {
        estado: 'PENDIENTE',
        intentos: 0,
        version: 99,
        eventoExiste: false,
        sincronizadoEn: null,
        ultimoErrorMensaje: null,
      });
      harness.gateway.insertOrConfirmEvent.mockClear();

      let feedback = await harness.service.executeSingleOutboxTask(
        harness.store.buildOutboxTask(RESERVA_DE_B)!
      );

      expect(feedback.estadoSincronizacion).toBe('RECONEXION_REQUERIDA');
      expect(harness.gateway.insertOrConfirmEvent).not.toHaveBeenCalled();
      expect(harness.store.logs.at(-1)?.errorCodigo).toBe('TOKEN_CIPHER_INVALID');
    });
  });

  describe('Validación de entradas', () => {
    it.each([
      ['no-es-un-uuid'],
      ["1' OR '1'='1"],
      ['1;DROP TABLE reservas'],
      ['..%2F..%2Fetc%2Fpasswd'],
    ])('rechaza reservaId malicioso "%s" con 400 sin consultar la base de datos', async (maliciousId) => {
      let token = harness.tokenFor(STUDENT_A);
      let retryResponse = await harness.request(
        'POST',
        `/api/google-calendar/reservations/${encodeURIComponent(maliciousId)}/retry`,
        { token }
      );
      let icsResponse = await harness.request(
        'GET',
        `/api/google-calendar/reservations/${encodeURIComponent(maliciousId)}/ics`
      );

      for (let response of [retryResponse, icsResponse]) {
        let body = await response.json();
        expect(response.status).toBe(400);
        expect(body.errorCode).toBe('VALIDATION_ERROR');
        expect(JSON.stringify(body)).not.toContain(maliciousId);
      }
      expect(harness.query.resetSyncTaskForManualRetry).not.toHaveBeenCalled();
      expect(harness.query.findReservationForCalendarExport).not.toHaveBeenCalled();
    });

    it('las consultas SQL del slice son parametrizadas: no interpolan valores dentro del texto SQL', () => {
      let querySource = readFileSync(
        path.join(__dirname, 'google-calendar.query.ts'),
        'utf8'
      );
      let rawSqlBlocks = [
        ...querySource.matchAll(/\$(?:query|execute)RawUnsafe[^(]*\(\s*`([\s\S]*?)`/g),
      ].map((match) => match[1]);

      expect(rawSqlBlocks.length).toBeGreaterThan(0);
      for (let sqlBlock of rawSqlBlocks) {
        expect(sqlBlock).not.toContain('${');
      }
    });
  });

  describe('No exposición de secretos', () => {
    it('ninguna respuesta HTTP del flujo devuelve refresh_token, access_token, token cifrado ni client secret', async () => {
      await connectStudent(STUDENT_A);
      let token = harness.tokenFor(STUDENT_A);
      let encryptedToken = harness.store.connections
        .get(STUDENT_A.usuarioId)!
        .refreshTokenCifrado!;

      let responses = await Promise.all([
        harness.request('GET', '/api/google-calendar/status', { token }),
        harness.request('GET', '/api/google-calendar/reservations', { token }),
        harness.request('POST', '/api/google-calendar/reservations/schedule-all', { token }),
        harness.request('POST', '/api/google-calendar/oauth/authorize', { token }),
      ]);

      for (let response of responses) {
        let rawBody = await response.text();
        expect(rawBody).not.toContain(SIMULATED_REFRESH_TOKEN);
        expect(rawBody).not.toContain(SIMULATED_ACCESS_TOKEN);
        expect(rawBody).not.toContain(encryptedToken.toString('base64'));
        expect(rawBody).not.toContain(FAKE_GOOGLE_CLIENT_SECRET);
        expect(rawBody).not.toMatch(/refreshToken|refresh_token_cifrado|codeVerifier/i);
      }
    });

    it('los errores de Google se guardan en la auditoría con los tokens redactados', async () => {
      await connectStudent(STUDENT_A);
      harness.gateway.insertOrConfirmEvent.mockRejectedValue(
        new Error(
          `Fallo al llamar a Google con Bearer ${SIMULATED_ACCESS_TOKEN} y refresh ${SIMULATED_REFRESH_TOKEN}`
        )
      );

      await harness.request('POST', '/api/google-calendar/reservations/schedule-all', {
        token: harness.tokenFor(STUDENT_A),
      });

      let serializedLogs = JSON.stringify(harness.store.logs);
      expect(harness.store.logs.some((log) => log.exitoso === false)).toBe(true);
      expect(serializedLogs).not.toContain(SIMULATED_ACCESS_TOKEN);
      expect(serializedLogs).not.toContain(SIMULATED_REFRESH_TOKEN);
      expect(
        sanitizeGoogleErrorMessage(`token ${SIMULATED_REFRESH_TOKEN}`)
      ).toBe('token [REFRESH_TOKEN_REDACTED]');
    });

    it('los errores internos no exponen stack traces ni detalles técnicos fuera de desarrollo', async () => {
      let previousNodeEnv = process.env.NODE_ENV;
      let previousJwtSecret = process.env.JWT_SECRET;
      process.env.NODE_ENV = 'production';
      // En producción el servidor exige un JWT_SECRET propio (ver resolveJwtSecret).
      process.env.JWT_SECRET = 'secreto-de-prueba-'.padEnd(48, 'x');
      harness.query.findConnectionByUserId.mockRejectedValueOnce(
        new Error('connect ECONNREFUSED 10.0.0.5:5432 password=supersecreta')
      );

      try {
        let response = await harness.request('GET', '/api/google-calendar/status', {
          token: harness.tokenFor(STUDENT_A),
        });
        let rawBody = await response.text();

        expect(response.status).toBe(503);
        expect(rawBody).not.toContain('ECONNREFUSED');
        expect(rawBody).not.toContain('supersecreta');
        expect(rawBody).not.toMatch(/at .*\.ts:\d+/);
      } finally {
        process.env.NODE_ENV = previousNodeEnv;
        if (previousJwtSecret === undefined) {
          delete process.env.JWT_SECRET;
        } else {
          process.env.JWT_SECRET = previousJwtSecret;
        }
      }
    });
  });

  describe('Inyección en archivos .ics y cabeceras', () => {
    it('neutraliza saltos de línea (CRLF, LF y CR sueltos) que intenten inyectar propiedades en el .ics', () => {
      let icsContent = GoogleCalendarLinksHelper.buildIcsCalendarFileContent({
        reservaId: RESERVA_DE_A,
        espacioNombre: 'Cancha\r\nATTENDEE:mailto:victima@unal.edu.co',
        espacioCodigo: 'CON-001',
        ubicacionTexto: 'Edificio 761\rURL:https://evil.example.com',
        disciplinaNombre: 'Fútbol\nEND:VEVENT',
        fechaInicio: new Date('2026-12-10T15:00:00Z'),
        fechaFin: new Date('2026-12-10T16:00:00Z'),
      });

      let icsLines = icsContent.split(/\r\n|\r|\n/);
      expect(icsLines.some((line) => line.startsWith('ATTENDEE'))).toBe(false);
      expect(icsLines.some((line) => line.startsWith('URL:'))).toBe(false);
      expect(icsLines.filter((line) => line === 'END:VEVENT')).toHaveLength(1);
      expect(icsLines.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(1);
    });

    it('sanea el nombre del archivo .ics en Content-Disposition aunque el código del espacio traiga caracteres peligrosos', async () => {
      harness.store.addReservation(
        buildReservation(RESERVA_DE_A, STUDENT_A.usuarioId, 24, {
          espacioCodigo: 'CON-001"; filename=../../evil.sh\r\nX-Injected: 1',
        })
      );

      let response = await harness.request(
        'GET',
        `/api/google-calendar/reservations/${RESERVA_DE_A}/ics`
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toMatch(
        /^attachment; filename="cita-unal-space-[a-z0-9-]+-[0-9a-f]{8}\.ics"$/
      );
      expect(response.headers.get('x-injected')).toBeNull();
    });

    it('la descripción del evento en Google no incluye datos personales del estudiante', () => {
      let description = GoogleCalendarLinksHelper.buildPrivacySafeEventDescription({
        reservaId: RESERVA_DE_A,
        espacioNombre: 'Cancha de Tenis 1',
        espacioCodigo: 'TEN-001',
        ubicacionTexto: 'Sector Tenis',
        disciplinaNombre: 'Tenis de Campo',
        fechaInicio: new Date(),
        fechaFin: new Date(),
      });

      expect(description).not.toContain(STUDENT_A.correo);
      expect(description).not.toContain(STUDENT_A.codigoEstudiantil);
      expect(description).not.toContain(STUDENT_A.nombres);
    });
  });
});
