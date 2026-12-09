import { google, calendar_v3 } from 'googleapis';
import { CodeChallengeMethod } from 'google-auth-library';
import {
  GoogleApiConfiguration,
  GoogleApiConfigService,
} from '../../shared/config/google-api-config';
import { CalendarEventUpsertInput } from './google-calendar.dto';
import {
  GOOGLE_CALENDAR_RESOURCE_SCHEMA,
  GOOGLE_EVENT_RESOURCE_SCHEMA,
  GOOGLE_TOKEN_RESPONSE_SCHEMA,
  GOOGLE_USERINFO_SCHEMA,
  GoogleApiResponseValidationError,
  extractVerifiedEmailFromIdToken,
  parseGoogleApiPayload,
} from './google-api-responses.schema';

export type GoogleErrorCategory =
  | 'AUTH_REVOKED'
  | 'RATE_LIMIT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'TRANSIENT_NETWORK_OR_SERVER'
  | 'PERMANENT_ERROR';

export interface ClassifiedGoogleApiError {
  category: GoogleErrorCategory;
  httpStatus: number | null;
  errorCode: string;
  safeMessage: string;
}

export interface ExchangedGoogleTokens {
  refreshToken: string | null;
  accessToken: string | null;
  grantedScopes: string[];
  googleEmail: string | null;
}

/**
 * [T05 / SCRUM-9] Comprueba que Google devolvió el evento con el ID determinista que enviamos.
 * Si no coincide, la cita quedaría vinculada a un evento distinto del que creemos haber escrito.
 *
 * @param {unknown} eventData Cuerpo devuelto por `events.insert` / `events.patch`.
 * @param {string} expectedEventId ID determinista calculado para la cita.
 * @param {string} contextDescription Operación que produjo la respuesta.
 * @returns {void}
 */
export function assertEventMatchesExpectedId(
  eventData: unknown,
  expectedEventId: string,
  contextDescription: string
): void {
  let eventResource = parseGoogleApiPayload(
    GOOGLE_EVENT_RESOURCE_SCHEMA,
    eventData,
    contextDescription
  );
  if (eventResource.id !== expectedEventId) {
    throw new GoogleApiResponseValidationError(contextDescription, ['id']);
  }
}

export interface GoogleCalendarExternalGateway {
  generateAuthorizationUrl(parameters: {
    stateToken: string;
    codeChallenge: string;
  }): string;

  exchangeAuthorizationCode(parameters: {
    authorizationCode: string;
    codeVerifier: string;
  }): Promise<ExchangedGoogleTokens>;

  ensureSecondaryCalendar(
    refreshToken: string,
    existingCalendarId?: string | null
  ): Promise<string>;

  insertOrConfirmEvent(
    refreshToken: string,
    calendarId: string,
    eventPayload: CalendarEventUpsertInput
  ): Promise<{ httpStatus: number }>;

  patchOrRecreateEvent(
    refreshToken: string,
    calendarId: string,
    eventPayload: CalendarEventUpsertInput
  ): Promise<{ httpStatus: number }>;

  deleteEventIdempotent(
    refreshToken: string,
    calendarId: string,
    googleEventId: string
  ): Promise<{ httpStatus: number }>;

  revokeRefreshToken(refreshToken: string): Promise<void>;
}

const RATE_LIMIT_REASONS = new Set<string>([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
  'dailyLimitExceeded',
]);

const TRANSIENT_NETWORK_CODES = new Set<string>([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'ABORT_ERR',
]);

/**
 * Redacta cualquier posible patrón de token OAuth antes de almacenar mensajes técnicos en base de datos o logs.
 *
 * @param {string} rawErrorMessage Mensaje original de la excepción.
 * @returns {string} Mensaje técnico sanitizado sin credenciales.
 */
export function sanitizeGoogleErrorMessage(rawErrorMessage: string): string {
  return String(rawErrorMessage || 'Error desconocido al invocar Google Calendar API.')
    .replace(/ya29\.[A-Za-z0-9\-_]+/g, '[ACCESS_TOKEN_REDACTED]')
    .replace(/1\/\/[A-Za-z0-9\-_]+/g, '[REFRESH_TOKEN_REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .slice(0, 500);
}

/**
 * Clasifica los errores arrojados por `googleapis` / `google-auth-library` según la tabla de manejo
 * de respuestas de REQ-03 §7.4 y los 6 escenarios de Manejo de Errores de HU-003.
 *
 * @param {unknown} caughtError Excepción capturada al comunicarse con Google OAuth o Calendar API v3.
 * @returns {ClassifiedGoogleApiError} Clasificación estructurada y sanitizada del error.
 */
export function classifyGoogleApiError(
  caughtError: unknown
): ClassifiedGoogleApiError {
  // [T05 / SCRUM-9] Una respuesta de Google con forma inválida no se arregla reintentando.
  if (caughtError instanceof GoogleApiResponseValidationError) {
    return {
      category: 'PERMANENT_ERROR',
      httpStatus: null,
      errorCode: caughtError.errorCode,
      safeMessage: caughtError.message,
    };
  }

  let errorObject = (caughtError || {}) as Record<string, any>;
  let responseObject = errorObject.response as Record<string, any> | undefined;
  let responseData = responseObject?.data as Record<string, any> | undefined;

  let rawStatusCandidate =
    responseObject?.status ??
    (typeof errorObject.status === 'number' ? errorObject.status : null) ??
    (typeof errorObject.code === 'number' ? errorObject.code : null);

  let httpStatus: number | null =
    typeof rawStatusCandidate === 'number' &&
    rawStatusCandidate >= 100 &&
    rawStatusCandidate <= 599
      ? rawStatusCandidate
      : null;

  let rawOAuthErrorTag =
    typeof responseData?.error === 'string'
      ? responseData.error
      : typeof errorObject.error === 'string'
        ? errorObject.error
        : '';

  let firstGoogleReason =
    responseData?.error?.errors?.[0]?.reason ||
    errorObject.errors?.[0]?.reason ||
    '';

  let rawMessage =
    responseData?.error_description ||
    responseData?.error?.message ||
    errorObject.message ||
    'Fallo en la comunicación con Google Calendar API.';

  let safeMessage = sanitizeGoogleErrorMessage(rawMessage);

  if (
    httpStatus === 401 ||
    rawOAuthErrorTag === 'invalid_grant' ||
    rawOAuthErrorTag === 'unauthorized_client' ||
    /invalid_grant|token has been expired or revoked/i.test(rawMessage)
  ) {
    return {
      category: 'AUTH_REVOKED',
      httpStatus: httpStatus ?? 401,
      errorCode: '401_invalid_grant',
      safeMessage,
    };
  }

  if (
    httpStatus === 429 ||
    (httpStatus === 403 && RATE_LIMIT_REASONS.has(firstGoogleReason))
  ) {
    return {
      category: 'RATE_LIMIT',
      httpStatus,
      errorCode: `${httpStatus}_${firstGoogleReason || 'rateLimitExceeded'}`,
      safeMessage,
    };
  }

  if (httpStatus === 404 || httpStatus === 410) {
    return {
      category: 'NOT_FOUND',
      httpStatus,
      errorCode: `${httpStatus}_not_found`,
      safeMessage,
    };
  }

  if (httpStatus === 409) {
    return {
      category: 'CONFLICT',
      httpStatus: 409,
      errorCode: '409_conflict',
      safeMessage,
    };
  }

  let networkCode =
    typeof errorObject.code === 'string' ? errorObject.code : '';
  if (
    httpStatus === null ||
    httpStatus >= 500 ||
    TRANSIENT_NETWORK_CODES.has(networkCode) ||
    errorObject.name === 'AbortError'
  ) {
    return {
      category: 'TRANSIENT_NETWORK_OR_SERVER',
      httpStatus,
      errorCode: httpStatus ? `${httpStatus}_server_error` : 'NETWORK_TIMEOUT',
      safeMessage,
    };
  }

  return {
    category: 'PERMANENT_ERROR',
    httpStatus,
    errorCode: `${httpStatus}_${firstGoogleReason || 'api_error'}`,
    safeMessage,
  };
}

/**
 * Adaptador oficial de producción hacia Google OAuth 2.0 y Google Calendar API v3 usando `googleapis`.
 */
export class GoogleApisCalendarGateway
  implements GoogleCalendarExternalGateway
{
  private readonly configurationProvider: () => GoogleApiConfiguration;

  /**
   * Construye el gateway hacia Google Calendar API v3.
   *
   * @param {() => GoogleApiConfiguration} [configurationProvider] Proveedor de configuración de Google APIs.
   */
  constructor(
    configurationProvider: () => GoogleApiConfiguration = () =>
      GoogleApiConfigService.loadConfiguration()
  ) {
    this.configurationProvider = configurationProvider;
  }

  /**
   * Construye la URL de autorización OAuth 2.0 de Google con PKCE (`S256`), `state` anti-CSRF y acceso `offline`.
   *
   * @param {{ stateToken: string; codeChallenge: string }} parameters Token `state` firmado y desafío PKCE `S256`.
   * @returns {string} URL completa hacia la pantalla de consentimiento de Google.
   */
  public generateAuthorizationUrl(parameters: {
    stateToken: string;
    codeChallenge: string;
  }): string {
    let configuration = GoogleApiConfigService.assertOAuthCredentialsConfigured(
      this.configurationProvider()
    );
    let oauthClient = GoogleApiConfigService.createOAuth2Client(configuration);

    return oauthClient.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
      scope: configuration.scopes,
      state: parameters.stateToken,
      code_challenge: parameters.codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
    });
  }

  /**
   * Canjea el código de autorización OAuth 2.0 junto con `codeVerifier` (PKCE) por tokens
   * y obtiene el correo electrónico de la cuenta de Google vinculada (HU-003 CA #1).
   *
   * @param {{ authorizationCode: string; codeVerifier: string }} parameters Código de autorización y verificador PKCE.
   * @returns {Promise<ExchangedGoogleTokens>} Tokens obtenidos, scopes concedidos y `googleEmail`.
   */
  public async exchangeAuthorizationCode(parameters: {
    authorizationCode: string;
    codeVerifier: string;
  }): Promise<ExchangedGoogleTokens> {
    let configuration = GoogleApiConfigService.assertOAuthCredentialsConfigured(
      this.configurationProvider()
    );
    let oauthClient = GoogleApiConfigService.createOAuth2Client(configuration);

    let tokenResponse = await oauthClient.getToken({
      code: parameters.authorizationCode,
      codeVerifier: parameters.codeVerifier,
    });

    // [T05 / SCRUM-9] Validar el cuerpo devuelto por el endpoint de tokens antes de usarlo.
    let credentials = parseGoogleApiPayload(
      GOOGLE_TOKEN_RESPONSE_SCHEMA,
      tokenResponse.tokens,
      'intercambio de código OAuth'
    );
    oauthClient.setCredentials(tokenResponse.tokens);

    let grantedScopes = credentials.scope
      ? credentials.scope
          .split(/\s+/)
          .map((scopeItem) => scopeItem.trim())
          .filter(Boolean)
      : [...configuration.scopes];

    let resolvedGoogleEmail = extractVerifiedEmailFromIdToken(
      credentials.id_token,
      configuration.clientId
    );

    if (!resolvedGoogleEmail && credentials.access_token) {
      try {
        let oauth2Api = google.oauth2({ version: 'v2', auth: oauthClient });
        let userInfoResponse = await oauth2Api.userinfo.get();
        let userInfoResult = GOOGLE_USERINFO_SCHEMA.safeParse(
          userInfoResponse.data
        );
        resolvedGoogleEmail =
          userInfoResult.success &&
          userInfoResult.data.verified_email !== false
            ? userInfoResult.data.email
            : null;
      } catch {
        // Si el usuario otorgó únicamente calendar.app.created sin email, continuamos sin fallar.
      }
    }

    return {
      refreshToken: credentials.refresh_token || null,
      accessToken: credentials.access_token || null,
      grantedScopes,
      googleEmail: resolvedGoogleEmail,
    };
  }


  /**
   * Construye un cliente autenticado de Google Calendar API v3 usando exclusivamente el `refreshToken` en memoria.
   *
   * @param {string} refreshToken Refresh token descifrado en memoria para la operación puntual.
   * @returns {calendar_v3.Calendar} Instancia autenticada del cliente Google Calendar v3.
   */
  private buildAuthenticatedCalendarClient(
    refreshToken: string
  ): calendar_v3.Calendar {
    let configuration = GoogleApiConfigService.assertOAuthCredentialsConfigured(
      this.configurationProvider()
    );
    let oauthClient = GoogleApiConfigService.createOAuth2Client(configuration);
    oauthClient.setCredentials({ refresh_token: refreshToken });
    return google.calendar({ version: 'v3', auth: oauthClient });
  }

  /**
   * Verifica o crea el calendario secundario `"UNAL-SPACE"` en la cuenta de Google del estudiante
   * con zona horaria `America/Bogota` (HU-003 CA #1).
   *
   * @param {string} refreshToken Refresh token válido de la cuenta del estudiante.
   * @param {string | null} [existingCalendarId] ID de calendario previamente registrado si es una reconexión.
   * @returns {Promise<string>} Identificador (`calendario_id`) del calendario secundario `"UNAL-SPACE"`.
   */
  public async ensureSecondaryCalendar(
    refreshToken: string,
    existingCalendarId?: string | null
  ): Promise<string> {
    let configuration = this.configurationProvider();
    let calendarClient = this.buildAuthenticatedCalendarClient(refreshToken);

    if (existingCalendarId) {
      try {
        let existingResponse = await calendarClient.calendars.get({
          calendarId: existingCalendarId,
        });
        let existingCalendar = GOOGLE_CALENDAR_RESOURCE_SCHEMA.safeParse(
          existingResponse.data
        );
        if (existingCalendar.success) {
          return existingCalendar.data.id;
        }
      } catch (caughtError) {
        let classified = classifyGoogleApiError(caughtError);
        if (classified.category !== 'NOT_FOUND') {
          throw caughtError;
        }
      }
    }

    try {
      let calendarListResponse = await calendarClient.calendarList.list();
      let matchingCalendar = (calendarListResponse.data.items || []).find(
        (calendarEntry) =>
          calendarEntry.summary === configuration.calendarAppName &&
          !calendarEntry.deleted
      );
      if (matchingCalendar?.id) {
        return matchingCalendar.id;
      }
    } catch {
      // Con calendar.app.created, calendarList.list lista los calendarios creados por la app; si falla, creamos uno nuevo.
    }

    let createdCalendarResponse = await calendarClient.calendars.insert({
      requestBody: {
        summary: configuration.calendarAppName,
        description:
          'Citas de espacios universitarios agendadas en UNAL-SPACE (Universidad Nacional de Colombia · Sede Bogotá)',
        timeZone: configuration.businessTimeZone,
      },
    });

    return parseGoogleApiPayload(
      GOOGLE_CALENDAR_RESOURCE_SCHEMA,
      createdCalendarResponse.data,
      'creación del calendario secundario UNAL-SPACE'
    ).id;
  }

  /**
   * Construye el cuerpo estándar del recurso `Event` de Google Calendar API v3 conforme a REQ-03 §7.4.
   *
   * @param {CalendarEventUpsertInput} eventPayload Datos normalizados de la cita.
   * @returns {calendar_v3.Schema$Event} Objeto `Event` listo para `insert` o `patch`.
   */
  private buildGoogleEventResource(
    eventPayload: CalendarEventUpsertInput
  ): calendar_v3.Schema$Event {
    return {
      id: eventPayload.eventId,
      summary: eventPayload.summary,
      location: eventPayload.location,
      description: eventPayload.description,
      status: 'confirmed',
      start: {
        dateTime: eventPayload.startDateTimeRfc3339,
        timeZone: eventPayload.timeZone,
      },
      end: {
        dateTime: eventPayload.endDateTimeRfc3339,
        timeZone: eventPayload.timeZone,
      },
      reminders: {
        useDefault: false,
        overrides: [
          {
            method: 'popup',
            minutes: eventPayload.reminderMinutes,
          },
        ],
      },
      extendedProperties: {
        private: {
          unalSpaceCitaId: eventPayload.reservaId,
        },
      },
    };
  }

  /**
   * Inserta un evento con ID determinista en Google Calendar (`events.insert`).
   * Si Google responde `409 Conflict` (reintento idempotente o ID reservado en estado `cancelled`),
   * actualiza y reactiva el mismo evento mediante `events.patch` sin duplicarlo (REQ-03 §7.4 / DB-REQ-03 §6.3).
   *
   * @param {string} refreshToken Refresh token del estudiante.
   * @param {string} calendarId ID del calendario secundario `"UNAL-SPACE"`.
   * @param {CalendarEventUpsertInput} eventPayload Datos del evento a crear.
   * @returns {Promise<{ httpStatus: number }>} Código HTTP resultante de Google Calendar API.
   */
  public async insertOrConfirmEvent(
    refreshToken: string,
    calendarId: string,
    eventPayload: CalendarEventUpsertInput
  ): Promise<{ httpStatus: number }> {
    let calendarClient = this.buildAuthenticatedCalendarClient(refreshToken);
    let eventResource = this.buildGoogleEventResource(eventPayload);

    try {
      let insertResponse = await calendarClient.events.insert({
        calendarId,
        requestBody: eventResource,
      });
      assertEventMatchesExpectedId(
        insertResponse.data,
        eventPayload.eventId,
        'events.insert'
      );
      return { httpStatus: insertResponse.status || 200 };
    } catch (caughtError) {
      let classified = classifyGoogleApiError(caughtError);
      if (classified.category === 'CONFLICT') {
        let { id: _omittedId, ...patchResource } = eventResource;
        let patchResponse = await calendarClient.events.patch({
          calendarId,
          eventId: eventPayload.eventId,
          requestBody: patchResource,
        });
        assertEventMatchesExpectedId(
          patchResponse.data,
          eventPayload.eventId,
          'events.patch tras 409'
        );
        return { httpStatus: patchResponse.status || 200 };
      }
      throw caughtError;
    }
  }

  /**
   * Actualiza un evento existente en Google Calendar (`events.patch`) para reflejar reprogramaciones (HU-003 CA #3).
   * Si el estudiante había eliminado manualmente el evento en Google (`404`/`410`), lo recrea automáticamente (HU-003 Error #5).
   *
   * @param {string} refreshToken Refresh token del estudiante.
   * @param {string} calendarId ID del calendario secundario `"UNAL-SPACE"`.
   * @param {CalendarEventUpsertInput} eventPayload Datos actualizados de la cita reprogramada.
   * @returns {Promise<{ httpStatus: number }>} Código HTTP resultante.
   */
  public async patchOrRecreateEvent(
    refreshToken: string,
    calendarId: string,
    eventPayload: CalendarEventUpsertInput
  ): Promise<{ httpStatus: number }> {
    let calendarClient = this.buildAuthenticatedCalendarClient(refreshToken);
    let { id: _omittedId, ...patchResource } =
      this.buildGoogleEventResource(eventPayload);

    try {
      let patchResponse = await calendarClient.events.patch({
        calendarId,
        eventId: eventPayload.eventId,
        requestBody: patchResource,
      });
      assertEventMatchesExpectedId(
        patchResponse.data,
        eventPayload.eventId,
        'events.patch'
      );
      return { httpStatus: patchResponse.status || 200 };
    } catch (caughtError) {
      let classified = classifyGoogleApiError(caughtError);
      if (classified.category === 'NOT_FOUND') {
        return this.insertOrConfirmEvent(
          refreshToken,
          calendarId,
          eventPayload
        );
      }
      throw caughtError;
    }
  }

  /**
   * Elimina el evento correspondiente a una cita cancelada (`events.delete`, HU-003 CA #4).
   * Si el evento ya había sido borrado manualmente por el estudiante (`404`/`410`), lo ignora sin error (HU-003 Error #5).
   *
   * @param {string} refreshToken Refresh token del estudiante.
   * @param {string} calendarId ID del calendario secundario `"UNAL-SPACE"`.
   * @param {string} googleEventId ID determinista del evento a eliminar.
   * @returns {Promise<{ httpStatus: number }>} Código HTTP resultante (`204` al eliminar o ignorar inexistente).
   */
  public async deleteEventIdempotent(
    refreshToken: string,
    calendarId: string,
    googleEventId: string
  ): Promise<{ httpStatus: number }> {
    let calendarClient = this.buildAuthenticatedCalendarClient(refreshToken);
    try {
      let deleteResponse = await calendarClient.events.delete({
        calendarId,
        eventId: googleEventId,
      });
      return { httpStatus: deleteResponse.status || 204 };
    } catch (caughtError) {
      let classified = classifyGoogleApiError(caughtError);
      if (classified.category === 'NOT_FOUND') {
        return { httpStatus: 204 };
      }
      throw caughtError;
    }
  }

  /**
   * Revoca el `refresh_token` del estudiante ante el endpoint oficial `oauth2.googleapis.com/revoke` (HU-003 CA #5).
   *
   * @param {string} refreshToken Refresh token a revocar.
   * @returns {Promise<void>} Promesa resuelta tras solicitar la revocación (ignora si ya estaba revocado).
   */
  public async revokeRefreshToken(refreshToken: string): Promise<void> {
    let configuration = this.configurationProvider();
    if (!configuration.isOAuthCredentialsConfigured) {
      return;
    }
    let oauthClient = GoogleApiConfigService.createOAuth2Client(configuration);
    try {
      await oauthClient.revokeToken(refreshToken);
    } catch {
      // Si el token ya había sido revocado por el usuario en myaccount.google.com, continuamos con la limpieza local.
    }
  }
}
