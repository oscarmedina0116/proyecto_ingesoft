import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { DB_TIMEZONE } from '../constants/app-constants';
import { ApplicationError } from '../middlewares/error-handler';

export const DEFAULT_GOOGLE_REDIRECT_URI =
  'http://localhost:3001/api/google-calendar/oauth/callback';

export const DEFAULT_FRONTEND_APP_URL = 'http://localhost:5173';

export const MINIMUM_CALENDAR_SCOPE =
  'https://www.googleapis.com/auth/calendar.app.created';

export const DISCOURAGED_BROAD_CALENDAR_SCOPES = new Set<string>([
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
]);

export const DEFAULT_GOOGLE_SCOPES: readonly string[] = [
  MINIMUM_CALENDAR_SCOPE,
  'openid',
  'email',
];

export const DEFAULT_SECONDARY_CALENDAR_NAME = 'UNAL-SPACE';

export const DEFAULT_REMINDER_MINUTES = 30;

export const DEFAULT_SYNC_MAX_RETRIES = 5;

export const DEFAULT_SYNC_BASE_RETRY_SECONDS = 30;

export const DEFAULT_SYNC_WORKER_INTERVAL_MS = 15000;

const GOOGLE_API_ENV_SCHEMA = z.object({
  GOOGLE_CLIENT_ID: z.string().trim().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().trim().optional().default(''),
  GOOGLE_REDIRECT_URI: z
    .string()
    .trim()
    .url('GOOGLE_REDIRECT_URI debe ser una URL válida.')
    .default(DEFAULT_GOOGLE_REDIRECT_URI),
  GOOGLE_SCOPES: z
    .string()
    .trim()
    .optional()
    .default(DEFAULT_GOOGLE_SCOPES.join(' ')),
  GOOGLE_CALENDAR_APP_NAME: z
    .string()
    .trim()
    .min(1)
    .default(DEFAULT_SECONDARY_CALENDAR_NAME),
  GOOGLE_CALENDAR_DEFAULT_REMINDER_MINUTES: z.coerce
    .number()
    .int()
    .min(0)
    .max(1440)
    .default(DEFAULT_REMINDER_MINUTES),
  GOOGLE_SYNC_MAX_RETRIES: z.coerce
    .number()
    .int()
    .min(1)
    .max(15)
    .default(DEFAULT_SYNC_MAX_RETRIES),
  GOOGLE_SYNC_BASE_RETRY_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3600)
    .default(DEFAULT_SYNC_BASE_RETRY_SECONDS),
  GOOGLE_SYNC_WORKER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(DEFAULT_SYNC_WORKER_INTERVAL_MS),
  FRONTEND_APP_URL: z
    .string()
    .trim()
    .url('FRONTEND_APP_URL debe ser una URL válida.')
    .default(DEFAULT_FRONTEND_APP_URL),
});

export interface GoogleApiConfiguration {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly scopes: string[];
  readonly calendarAppName: string;
  readonly defaultReminderMinutes: number;
  readonly syncMaxRetries: number;
  readonly syncBaseRetrySeconds: number;
  readonly syncWorkerIntervalMs: number;
  readonly frontendAppUrl: string;
  readonly businessTimeZone: string;
  readonly isOAuthCredentialsConfigured: boolean;
}

/**
 * Servicio de configuración y factoría de clientes para Google Cloud OAuth 2.0 y Google Calendar API v3.
 * Implementa la subtarea [T03] (SCRUM-10) alineada con REQ-03 y HU-003.
 */
export class GoogleApiConfigService {
  /**
   * Convierte una cadena de permisos OAuth separados por espacios o comas en una lista normalizada,
   * asegurando siempre la presencia del scope mínimo `calendar.app.created` (REQ-03 §7.2).
   *
   * @param {string} [rawScopesValue] Cadena cruda proveniente de `GOOGLE_SCOPES`.
   * @returns {string[]} Arreglo sin duplicados con los scopes OAuth 2.0 requeridos.
   */
  public static parseScopesList(rawScopesValue?: string): string[] {
    let trimmedScopesText = (rawScopesValue || '').trim();
    if (!trimmedScopesText) {
      return [...DEFAULT_GOOGLE_SCOPES];
    }

    let splitItems = trimmedScopesText
      .split(/[\s,]+/)
      .map((scopeEntry) => scopeEntry.trim())
      .filter((scopeEntry) => scopeEntry.length > 0);

    let deduplicatedScopesSet = new Set<string>(splitItems);
    if (!deduplicatedScopesSet.has(MINIMUM_CALENDAR_SCOPE)) {
      deduplicatedScopesSet.add(MINIMUM_CALENDAR_SCOPE);
    }

    return Array.from(deduplicatedScopesSet);
  }

  /**
   * Verifica que el conjunto de scopes cumpla con el principio de mínimo privilegio de Google (REQ-03 §7.2),
   * utilizando `calendar.app.created` y evitando scopes amplios descartados sobre todos los calendarios.
   *
   * @param {string[]} scopesList Lista de permisos OAuth a evaluar.
   * @returns {boolean} `true` si incluye el scope mínimo y no solicita acceso global a todos los calendarios.
   */
  public static isMinimumPrivilegeScopeSet(scopesList: string[]): boolean {
    let hasMinimumCalendarScope = scopesList.includes(MINIMUM_CALENDAR_SCOPE);
    let hasDiscouragedBroadScope = scopesList.some((scopeItem) =>
      DISCOURAGED_BROAD_CALENDAR_SCOPES.has(scopeItem)
    );
    return hasMinimumCalendarScope && !hasDiscouragedBroadScope;
  }

  /**
   * Carga, valida y normaliza las variables de entorno de Google APIs mediante Zod.
   *
   * @param {NodeJS.ProcessEnv} [environmentVariables] Objeto de variables de entorno (por defecto `process.env`).
   * @returns {GoogleApiConfiguration} Configuración inmutable y tipada para Google Calendar API.
   */
  public static loadConfiguration(
    environmentVariables: NodeJS.ProcessEnv = process.env
  ): GoogleApiConfiguration {
    let sanitizedEnvInput: Record<string, string | undefined> = {
      GOOGLE_CLIENT_ID: environmentVariables.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: environmentVariables.GOOGLE_CLIENT_SECRET,
      GOOGLE_REDIRECT_URI:
        environmentVariables.GOOGLE_REDIRECT_URI || undefined,
      GOOGLE_SCOPES: environmentVariables.GOOGLE_SCOPES || undefined,
      GOOGLE_CALENDAR_APP_NAME:
        environmentVariables.GOOGLE_CALENDAR_APP_NAME || undefined,
      GOOGLE_CALENDAR_DEFAULT_REMINDER_MINUTES:
        environmentVariables.GOOGLE_CALENDAR_DEFAULT_REMINDER_MINUTES ||
        undefined,
      GOOGLE_SYNC_MAX_RETRIES:
        environmentVariables.GOOGLE_SYNC_MAX_RETRIES || undefined,
      GOOGLE_SYNC_BASE_RETRY_SECONDS:
        environmentVariables.GOOGLE_SYNC_BASE_RETRY_SECONDS || undefined,
      GOOGLE_SYNC_WORKER_INTERVAL_MS:
        environmentVariables.GOOGLE_SYNC_WORKER_INTERVAL_MS || undefined,
      FRONTEND_APP_URL: environmentVariables.FRONTEND_APP_URL || undefined,
    };

    let parsedEnvironment = GOOGLE_API_ENV_SCHEMA.parse(sanitizedEnvInput);
    let normalizedScopes = GoogleApiConfigService.parseScopesList(
      parsedEnvironment.GOOGLE_SCOPES
    );

    let hasClientCredentials =
      parsedEnvironment.GOOGLE_CLIENT_ID.length > 0 &&
      parsedEnvironment.GOOGLE_CLIENT_SECRET.length > 0;

    return Object.freeze({
      clientId: parsedEnvironment.GOOGLE_CLIENT_ID,
      clientSecret: parsedEnvironment.GOOGLE_CLIENT_SECRET,
      redirectUri: parsedEnvironment.GOOGLE_REDIRECT_URI,
      scopes: normalizedScopes,
      calendarAppName: parsedEnvironment.GOOGLE_CALENDAR_APP_NAME,
      defaultReminderMinutes:
        parsedEnvironment.GOOGLE_CALENDAR_DEFAULT_REMINDER_MINUTES,
      syncMaxRetries: parsedEnvironment.GOOGLE_SYNC_MAX_RETRIES,
      syncBaseRetrySeconds: parsedEnvironment.GOOGLE_SYNC_BASE_RETRY_SECONDS,
      syncWorkerIntervalMs: parsedEnvironment.GOOGLE_SYNC_WORKER_INTERVAL_MS,
      frontendAppUrl: parsedEnvironment.FRONTEND_APP_URL.replace(/\/+$/, ''),
      businessTimeZone: DB_TIMEZONE,
      isOAuthCredentialsConfigured: hasClientCredentials,
    });
  }

  /**
   * Valida que las credenciales `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` estén presentes
   * antes de iniciar un flujo real de consentimiento OAuth 2.0 contra Google.
   *
   * @param {GoogleApiConfiguration} [configuration] Configuración cargada de Google APIs.
   * @returns {GoogleApiConfiguration} La misma configuración validada si posee credenciales.
   */
  public static assertOAuthCredentialsConfigured(
    configuration: GoogleApiConfiguration = GoogleApiConfigService.loadConfiguration()
  ): GoogleApiConfiguration {
    if (!configuration.isOAuthCredentialsConfigured) {
      throw new ApplicationError(
        'Las credenciales OAuth de Google Cloud (GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET) no están configuradas en el servidor. Configúralas en backend/.env o utiliza la opción "Agregar a mi calendario" (.ics / enlace directo).',
        503,
        'GOOGLE_OAUTH_NOT_CONFIGURED'
      );
    }

    return configuration;
  }

  /**
   * Crea una nueva instancia aislada de `OAuth2Client` del SDK oficial `googleapis`
   * para evitar contaminación de credenciales entre solicitudes concurrentes de distintos estudiantes.
   *
   * @param {GoogleApiConfiguration} [configuration] Configuración a utilizar (por defecto carga `process.env`).
   * @returns {OAuth2Client} Cliente OAuth 2.0 configurado con `clientId`, `clientSecret` y `redirectUri`.
   */
  public static createOAuth2Client(
    configuration: GoogleApiConfiguration = GoogleApiConfigService.loadConfiguration()
  ): OAuth2Client {
    return new google.auth.OAuth2(
      configuration.clientId,
      configuration.clientSecret,
      configuration.redirectUri
    );
  }
}
