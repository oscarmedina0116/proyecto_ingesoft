import { z } from 'zod';

export type GoogleConnectionStateCode =
  | 'CONECTADA'
  | 'RECONEXION_REQUERIDA'
  | 'DESCONECTADA';

export type GoogleConnectionStateLabel =
  | 'Conectado'
  | 'Reconexión requerida'
  | 'No conectado';

export type CalendarSyncStateCode =
  | 'PENDIENTE'
  | 'SINCRONIZADA'
  | 'ERROR'
  | 'RECONEXION_REQUERIDA'
  | 'OMITIDA'
  | 'SIN_CONEXION';

export type CalendarSyncActionCode = 'CREAR' | 'ACTUALIZAR' | 'ELIMINAR';

export const OAUTH_CALLBACK_QUERY_SCHEMA = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

export const RESERVATION_ID_PARAMS_SCHEMA = z.object({
  reservaId: z
    .string()
    .uuid('El identificador de la cita (reservaId) debe ser un UUID válido.'),
});

export const RESCHEDULE_RESERVATION_SCHEMA = z.object({
  fecha: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'El formato de fecha debe ser YYYY-MM-DD'),
  horaInicio: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'El formato de horaInicio debe ser HH:MM'),
  duracionMinutos: z.number().int().min(60).max(120).optional().default(60),
  espacioId: z.string().uuid().optional(),
});

export interface OAuthPkceStatePayload {
  usuarioId: string;
  codeVerifier: string;
  nonce: string;
}

export interface GoogleConnectionStatusDto {
  estadoCodigo: GoogleConnectionStateCode;
  estadoTexto: GoogleConnectionStateLabel;
  googleEmail: string | null;
  calendarioId: string | null;
  calendarioNombre: string;
  scopesSolicitados: string[];
  descripcionPermisos: string;
  oauthConfiguradoEnServidor: boolean;
  mensajeEstado: string | null;
  conectadoEn: string | null;
}

export interface CalendarEventUpsertInput {
  eventId: string;
  reservaId: string;
  summary: string;
  location: string;
  description: string;
  startDateTimeRfc3339: string;
  endDateTimeRfc3339: string;
  timeZone: string;
  reminderMinutes: number;
}

export interface ReservationSyncDispatchFeedbackDto {
  sincronizacionEncolada: boolean;
  estadoSincronizacion: CalendarSyncStateCode;
  textoUi: string;
  googleEventId: string | null;
  duracionMs: number | null;
  advertenciaToast: string | null;
}

/**
 * [T07 / SCRUM-12] Resultado del botón "Agendar todas en Google Calendar".
 */
export interface BulkCalendarScheduleResultDto {
  totalEncoladas: number;
  totalSincronizadas: number;
  totalPendientes: number;
  requiereReconexion: boolean;
  mensaje: string;
}

export interface StudentReservationCalendarItemDto {
  reservaId: string;
  espacioId: string;
  espacioCodigo: string;
  espacioNombre: string;
  ubicacionEvento: string;
  disciplinaNombre: string;
  estadoReserva: string;
  fechaLocal: string;
  horaInicioLocal: string;
  horaFinLocal: string;
  inicioIso: string;
  finIso: string;
  googleEventId: string;
  estadoSincronizacion: CalendarSyncStateCode;
  textoSincronizacionUi: string;
  intentos: number;
  ultimoErrorMensaje: string | null;
  sincronizadoEn: string | null;
  puedeReintentar: boolean;
  /** [T07 / SCRUM-12] Cita activa y futura que aún no está en Google Calendar: habilita "Agendar en Google Calendar". */
  puedeAgendarEnGoogle: boolean;
  googleCalendarTemplateUrl: string;
  icsDownloadUrl: string;
}
