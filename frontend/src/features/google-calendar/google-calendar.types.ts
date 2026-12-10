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

export interface GoogleConnectionStatusData {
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

export interface ReservationSyncDispatchFeedback {
  sincronizacionEncolada: boolean;
  estadoSincronizacion: CalendarSyncStateCode;
  textoUi: string;
  googleEventId: string | null;
  duracionMs: number | null;
  advertenciaToast: string | null;
}

export interface StudentReservationCalendarItem {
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
  /** [T07 / SCRUM-12] Cita activa y futura que aún no está en Google Calendar. */
  puedeAgendarEnGoogle: boolean;
  googleCalendarTemplateUrl: string;
  icsDownloadUrl: string;
}

/** [T07 / SCRUM-12] Resultado del botón "Agendar todas en Google Calendar". */
export interface BulkCalendarScheduleResult {
  totalEncoladas: number;
  totalSincronizadas: number;
  totalPendientes: number;
  requiereReconexion: boolean;
  mensaje: string;
}
