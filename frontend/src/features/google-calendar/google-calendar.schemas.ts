/**
 * @file google-calendar.schemas.ts
 * @description [T05 / SCRUM-9] Contratos de las respuestas del backend para el slice `google-calendar`.
 * Cada validador coincide con un tipo de `google-calendar.types.ts`; si el backend cambia la forma
 * de una respuesta, el error se detecta aquí y no dentro de un componente.
 */
import {
  apiEnvelope,
  arrayOf,
  boolean,
  isoDateTime,
  nullable,
  number,
  object,
  oneOf,
  pattern,
  string,
} from '../../shared/api/response-validation';
import {
  GoogleConnectionStatusData,
  ReservationSyncDispatchFeedback,
  StudentReservationCalendarItem,
} from './google-calendar.types';

const CONNECTION_STATE_CODES = ['CONECTADA', 'RECONEXION_REQUERIDA', 'DESCONECTADA'] as const;
const CONNECTION_STATE_LABELS = ['Conectado', 'Reconexión requerida', 'No conectado'] as const;
const SYNC_STATE_CODES = [
  'PENDIENTE',
  'SINCRONIZADA',
  'ERROR',
  'RECONEXION_REQUERIDA',
  'OMITIDA',
  'SIN_CONEXION',
] as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HTTPS_OR_RELATIVE_URL_PATTERN = /^(https:\/\/|\/)/;

const uuid = () => pattern(UUID_PATTERN, 'un UUID');
const safeUrl = () =>
  pattern(HTTPS_OR_RELATIVE_URL_PATTERN, 'una URL https:// o una ruta relativa');

export const GOOGLE_CONNECTION_STATUS_VALIDATOR = object<GoogleConnectionStatusData>({
  estadoCodigo: oneOf(CONNECTION_STATE_CODES),
  estadoTexto: oneOf(CONNECTION_STATE_LABELS),
  googleEmail: nullable(string()),
  calendarioId: nullable(string()),
  calendarioNombre: string(),
  scopesSolicitados: arrayOf(string()),
  descripcionPermisos: string(),
  oauthConfiguradoEnServidor: boolean(),
  mensajeEstado: nullable(string()),
  conectadoEn: nullable(isoDateTime()),
});

export interface OAuthAuthorizationData {
  authorizationUrl: string;
  scopes: string[];
  calendarName: string;
  descripcionPermisos: string;
}

/** La URL de autorización solo puede apuntar al servidor OAuth de Google (evita redirecciones abiertas). */
export const OAUTH_AUTHORIZATION_VALIDATOR = object<OAuthAuthorizationData>({
  authorizationUrl: pattern(
    /^https:\/\/accounts\.google\.com\//,
    'una URL de https://accounts.google.com/'
  ),
  scopes: arrayOf(string({ nonEmpty: true })),
  calendarName: string(),
  descripcionPermisos: string(),
});

export const SYNC_DISPATCH_FEEDBACK_VALIDATOR = object<ReservationSyncDispatchFeedback>({
  sincronizacionEncolada: boolean(),
  estadoSincronizacion: oneOf(SYNC_STATE_CODES),
  textoUi: string(),
  googleEventId: nullable(string()),
  duracionMs: nullable(number({ min: 0 })),
  advertenciaToast: nullable(string()),
});

export const STUDENT_RESERVATION_ITEM_VALIDATOR = object<StudentReservationCalendarItem>({
  reservaId: uuid(),
  espacioId: uuid(),
  espacioCodigo: string(),
  espacioNombre: string(),
  ubicacionEvento: string(),
  disciplinaNombre: string(),
  estadoReserva: string(),
  fechaLocal: string({ nonEmpty: true }),
  horaInicioLocal: string({ nonEmpty: true }),
  horaFinLocal: string({ nonEmpty: true }),
  inicioIso: isoDateTime(),
  finIso: isoDateTime(),
  googleEventId: string(),
  estadoSincronizacion: oneOf(SYNC_STATE_CODES),
  textoSincronizacionUi: string(),
  intentos: number({ integer: true, min: 0 }),
  ultimoErrorMensaje: nullable(string()),
  sincronizadoEn: nullable(isoDateTime()),
  puedeReintentar: boolean(),
  googleCalendarTemplateUrl: safeUrl(),
  icsDownloadUrl: safeUrl(),
});

export const GOOGLE_CONNECTION_STATUS_RESPONSE = apiEnvelope(GOOGLE_CONNECTION_STATUS_VALIDATOR);
export const OAUTH_AUTHORIZATION_RESPONSE = apiEnvelope(OAUTH_AUTHORIZATION_VALIDATOR);
export const SYNC_DISPATCH_FEEDBACK_RESPONSE = apiEnvelope(SYNC_DISPATCH_FEEDBACK_VALIDATOR);
export const STUDENT_RESERVATIONS_RESPONSE = apiEnvelope(
  arrayOf(STUDENT_RESERVATION_ITEM_VALIDATOR)
);
