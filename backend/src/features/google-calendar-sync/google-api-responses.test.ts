import { describe, expect, it } from 'vitest';
import {
  GOOGLE_CALENDAR_RESOURCE_SCHEMA,
  GOOGLE_TOKEN_RESPONSE_SCHEMA,
  GoogleApiResponseValidationError,
  extractVerifiedEmailFromIdToken,
  parseGoogleApiPayload,
} from './google-api-responses.schema';
import {
  assertEventMatchesExpectedId,
  classifyGoogleApiError,
} from './google-calendar.gateway';

const CLIENT_ID = 'cliente-prueba.apps.googleusercontent.com';
const NOW_SECONDS = 1_800_000_000;

function buildIdToken(claims: Record<string, unknown>): string {
  let encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.firma`;
}

const VALID_CLAIMS = {
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  exp: NOW_SECONDS + 3600,
  email: 'estudiante.prueba@unal.edu.co',
  email_verified: true,
};

describe('[T05 / SCRUM-9] Validación de respuestas de Google', () => {
  describe('extractVerifiedEmailFromIdToken', () => {
    it('devuelve el correo de un id_token válido para este cliente', () => {
      expect(
        extractVerifiedEmailFromIdToken(
          buildIdToken(VALID_CLAIMS),
          CLIENT_ID,
          NOW_SECONDS
        )
      ).toBe('estudiante.prueba@unal.edu.co');
    });

    it.each([
      ['emisor distinto', { iss: 'https://evil.example.com' }],
      ['audiencia de otro cliente', { aud: 'otro-cliente' }],
      ['token expirado', { exp: NOW_SECONDS - 1 }],
      ['correo sin verificar', { email_verified: false }],
      ['correo con formato inválido', { email: 'no-es-un-correo' }],
      ['correo ausente', { email: undefined }],
    ])('devuelve null con %s', (_caso, overrides) => {
      let token = buildIdToken({ ...VALID_CLAIMS, ...overrides });
      expect(
        extractVerifiedEmailFromIdToken(token, CLIENT_ID, NOW_SECONDS)
      ).toBeNull();
    });

    it('acepta audiencia en arreglo si incluye el cliente', () => {
      let token = buildIdToken({ ...VALID_CLAIMS, aud: ['x', CLIENT_ID] });
      expect(
        extractVerifiedEmailFromIdToken(token, CLIENT_ID, NOW_SECONDS)
      ).toBe(VALID_CLAIMS.email);
    });

    it.each([undefined, null, '', 'sin-puntos', 'a.!!!.c'])(
      'devuelve null con token mal formado (%s)',
      (badToken) => {
        expect(
          extractVerifiedEmailFromIdToken(badToken, CLIENT_ID, NOW_SECONDS)
        ).toBeNull();
      }
    );
  });

  describe('parseGoogleApiPayload', () => {
    it('acepta una respuesta de tokens correcta', () => {
      let parsed = parseGoogleApiPayload(
        GOOGLE_TOKEN_RESPONSE_SCHEMA,
        { access_token: 'ya29.x', refresh_token: '1//y', scope: 'openid' },
        'prueba'
      );
      expect(parsed.access_token).toBe('ya29.x');
    });

    it('rechaza una respuesta de tokens sin access_token', () => {
      expect(() =>
        parseGoogleApiPayload(
          GOOGLE_TOKEN_RESPONSE_SCHEMA,
          { refresh_token: '1//y' },
          'intercambio'
        )
      ).toThrow(GoogleApiResponseValidationError);
    });

    it('no incluye valores de tokens en el mensaje de error', () => {
      try {
        parseGoogleApiPayload(
          GOOGLE_TOKEN_RESPONSE_SCHEMA,
          { access_token: 42, refresh_token: 'SECRETO-NO-LOGUEAR' },
          'intercambio'
        );
        expect.unreachable();
      } catch (caughtError) {
        expect((caughtError as Error).message).not.toContain('SECRETO');
        expect(
          (caughtError as GoogleApiResponseValidationError).invalidFieldPaths
        ).toEqual(['access_token']);
      }
    });

    it('rechaza un calendario sin id', () => {
      expect(() =>
        parseGoogleApiPayload(GOOGLE_CALENDAR_RESOURCE_SCHEMA, {}, 'calendario')
      ).toThrow(GoogleApiResponseValidationError);
    });
  });

  describe('assertEventMatchesExpectedId', () => {
    it('acepta el evento con el ID determinista esperado', () => {
      expect(() =>
        assertEventMatchesExpectedId({ id: 'unal123' }, 'unal123', 'insert')
      ).not.toThrow();
    });

    it('rechaza un evento con ID distinto o ausente', () => {
      expect(() =>
        assertEventMatchesExpectedId({ id: 'otro' }, 'unal123', 'insert')
      ).toThrow(GoogleApiResponseValidationError);
      expect(() =>
        assertEventMatchesExpectedId(null, 'unal123', 'insert')
      ).toThrow(GoogleApiResponseValidationError);
    });
  });

  it('clasifica una respuesta inválida como error permanente (sin reintentos)', () => {
    let classified = classifyGoogleApiError(
      new GoogleApiResponseValidationError('prueba', ['id'])
    );
    expect(classified.category).toBe('PERMANENT_ERROR');
    expect(classified.errorCode).toBe('INVALID_GOOGLE_RESPONSE');
  });
});
