/**
 * @file google-api-responses.schema.ts
 * @description [T05 / SCRUM-9] Validación en tiempo de ejecución de las respuestas que
 * devuelven las APIs de Google (OAuth 2.0 / OpenID Connect y Calendar API v3).
 *
 * Los tipos de `googleapis` solo existen en compilación: si Google devuelve un cuerpo
 * inesperado (campo ausente, tipo distinto, `aud` de otro cliente), el código seguía
 * ejecutándose con datos inválidos. Estos esquemas fallan de forma explícita y con un
 * error que la clasificación de errores trata como permanente (no se reintenta).
 */
import { z } from 'zod';

export const GOOGLE_ID_TOKEN_ISSUERS = [
  'accounts.google.com',
  'https://accounts.google.com',
] as const;

/**
 * Error lanzado cuando una respuesta de Google no cumple el contrato esperado.
 * El mensaje nunca incluye valores de tokens: solo el contexto y las rutas de los campos inválidos.
 */
export class GoogleApiResponseValidationError extends Error {
  public readonly errorCode = 'INVALID_GOOGLE_RESPONSE';
  public readonly invalidFieldPaths: string[];

  constructor(contextDescription: string, invalidFieldPaths: string[]) {
    super(
      `Respuesta inválida de Google (${contextDescription}). Campos con problemas: ${
        invalidFieldPaths.length > 0 ? invalidFieldPaths.join(', ') : '(raíz)'
      }.`
    );
    this.name = 'GoogleApiResponseValidationError';
    this.invalidFieldPaths = invalidFieldPaths;
  }
}

const OPTIONAL_TOKEN_STRING = z.string().min(1).nullish();

/**
 * Credenciales devueltas por el endpoint de tokens de Google tras canjear el código OAuth.
 * `access_token` es obligatorio: sin él el intercambio no sirve para nada.
 */
export const GOOGLE_TOKEN_RESPONSE_SCHEMA = z.object({
  access_token: z.string().min(1),
  refresh_token: OPTIONAL_TOKEN_STRING,
  id_token: OPTIONAL_TOKEN_STRING,
  scope: z.string().nullish(),
  token_type: z.string().nullish(),
  expiry_date: z.number().nullish(),
});

export type GoogleTokenResponse = z.infer<typeof GOOGLE_TOKEN_RESPONSE_SCHEMA>;

/**
 * Reclamaciones mínimas que exigimos al `id_token` de OpenID Connect.
 * El token llega directamente del endpoint de tokens por TLS (OIDC Core §3.1.3.7 permite
 * confiar en TLS en vez de verificar la firma), pero sí comprobamos emisor, audiencia,
 * expiración y que el correo esté verificado.
 */
export const GOOGLE_ID_TOKEN_CLAIMS_SCHEMA = z.object({
  iss: z.enum(GOOGLE_ID_TOKEN_ISSUERS),
  aud: z.union([z.string().min(1), z.array(z.string().min(1)).nonempty()]),
  exp: z.number().int().positive(),
  email: z.string().email(),
  email_verified: z.union([z.literal(true), z.literal('true')]),
});

export type GoogleIdTokenClaims = z.infer<typeof GOOGLE_ID_TOKEN_CLAIMS_SCHEMA>;

/** Respuesta de `oauth2.userinfo.get` (solo nos interesa el correo verificado). */
export const GOOGLE_USERINFO_SCHEMA = z.object({
  email: z.string().email(),
  verified_email: z.boolean().nullish(),
});

/** Recurso `Calendar` de Calendar API v3 (`calendars.get` / `calendars.insert`). */
export const GOOGLE_CALENDAR_RESOURCE_SCHEMA = z.object({
  id: z.string().min(1),
});

/** Recurso `Event` devuelto por `events.insert` / `events.patch`. */
export const GOOGLE_EVENT_RESOURCE_SCHEMA = z.object({
  id: z.string().min(1),
  status: z.string().nullish(),
});

/**
 * Valida `payload` contra `schema` y devuelve el dato tipado o lanza
 * `GoogleApiResponseValidationError` con las rutas de los campos inválidos.
 */
export function parseGoogleApiPayload<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  payload: unknown,
  contextDescription: string
): z.infer<TSchema> {
  let parseResult = schema.safeParse(payload);
  if (!parseResult.success) {
    let invalidFieldPaths = parseResult.error.issues.map((issue) =>
      issue.path.length > 0 ? issue.path.join('.') : '(raíz)'
    );
    throw new GoogleApiResponseValidationError(
      contextDescription,
      Array.from(new Set(invalidFieldPaths))
    );
  }
  return parseResult.data;
}

/**
 * Decodifica el payload de un `id_token` y valida sus reclamaciones para `expectedClientId`.
 * Devuelve el correo verificado o `null` si el token falta, está mal formado, expiró,
 * pertenece a otro cliente o tiene el correo sin verificar.
 *
 * @param {string | null | undefined} idTokenJwt Token JWT OpenID Connect.
 * @param {string} expectedClientId `GOOGLE_CLIENT_ID` configurado en el servidor.
 * @param {number} [nowEpochSeconds] Hora actual en segundos (inyectable para pruebas).
 * @returns {string | null} Correo verificado de la cuenta de Google, o `null`.
 */
export function extractVerifiedEmailFromIdToken(
  idTokenJwt: string | null | undefined,
  expectedClientId: string,
  nowEpochSeconds: number = Math.floor(Date.now() / 1000)
): string | null {
  if (!idTokenJwt || !expectedClientId) {
    return null;
  }

  let jwtSegments = idTokenJwt.split('.');
  if (jwtSegments.length !== 3 || !jwtSegments[1]) {
    return null;
  }

  let rawClaims: unknown;
  try {
    rawClaims = JSON.parse(
      Buffer.from(jwtSegments[1], 'base64url').toString('utf-8')
    );
  } catch {
    return null;
  }

  let claimsResult = GOOGLE_ID_TOKEN_CLAIMS_SCHEMA.safeParse(rawClaims);
  if (!claimsResult.success) {
    return null;
  }

  let claims = claimsResult.data;
  let audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(expectedClientId)) {
    return null;
  }
  if (claims.exp <= nowEpochSeconds) {
    return null;
  }

  return claims.email;
}
