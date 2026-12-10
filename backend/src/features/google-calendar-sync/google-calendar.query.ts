import { prisma } from '../../shared/database/prisma';
import {
  CalendarSyncActionCode,
  CalendarSyncStateCode,
  GoogleConnectionStateCode,
} from './google-calendar.dto';

export interface StoredGoogleConnectionRow {
  id: string;
  usuarioId: string;
  googleEmail: string | null;
  calendarioId: string | null;
  refreshTokenCifrado: Buffer | null;
  claveVersion: number;
  scopesOtorgados: string[];
  estado: GoogleConnectionStateCode;
  conectadoEn: Date;
  desconectadoEn: Date | null;
  ultimoError: string | null;
}

export interface PendingOutboxTaskRow {
  sincronizacionId: string;
  reservaId: string;
  usuarioId: string;
  conexionId: string;
  googleEventId: string;
  accion: CalendarSyncActionCode;
  estadoSincronizacion: CalendarSyncStateCode;
  eventoExiste: boolean;
  intentos: number;
  version: number;
  tituloEvento: string;
  ubicacionEvento: string;
  inicioEvento: Date;
  finEvento: Date;
  zonaHoraria: string;
  estadoReserva: string;
  espacioCodigo: string;
  espacioNombre: string;
  disciplinaNombre: string;
  calendarioId: string | null;
  refreshTokenCifrado: Buffer | null;
  claveVersion: number;
  estadoConexion: GoogleConnectionStateCode;
}

export interface StudentReservationViewRow {
  reservaId: string;
  espacioId: string;
  espacioCodigo: string;
  espacioNombre: string;
  ubicacionEvento: string;
  disciplinaNombre: string;
  estadoReserva: string;
  fechaInicio: Date;
  fechaFin: Date;
  fechaLocal: string;
  horaInicioLocal: string;
  horaFinLocal: string;
  sincronizacionId: string | null;
  googleEventId: string | null;
  estadoSincronizacion: CalendarSyncStateCode | null;
  textoUi: string | null;
  intentos: number | null;
  ultimoErrorMensaje: string | null;
  sincronizadoEn: Date | null;
}

/**
 * Repositorio de consultas SQL nativas y Prisma para el Slice `google-calendar-sync` (REQ-03 / HU-003).
 * Interactúa con `conexiones_google`, `sincronizaciones_calendario`, `sincronizacion_calendario_log`,
 * `v_sincronizacion_citas`, `fn_desconectar_google` y `fn_resincronizar_citas` en PostgreSQL 16+.
 */
export class GoogleCalendarQuery {
  /**
   * Busca la conexión OAuth con Google registrada para un estudiante específico.
   *
   * @param {string} usuarioId UUID del estudiante en la tabla `usuarios`.
   * @returns {Promise<StoredGoogleConnectionRow | null>} Conexión almacenada o `null` si nunca ha conectado.
   */
  public async findConnectionByUserId(
    usuarioId: string
  ): Promise<StoredGoogleConnectionRow | null> {
    let connectionRecord = await prisma.conexionGoogle.findUnique({
      where: { usuarioId },
    });

    if (!connectionRecord) {
      return null;
    }

    return {
      id: connectionRecord.id,
      usuarioId: connectionRecord.usuarioId,
      googleEmail: connectionRecord.googleEmail,
      calendarioId: connectionRecord.calendarioId,
      refreshTokenCifrado: connectionRecord.refreshTokenCifrado
        ? Buffer.from(connectionRecord.refreshTokenCifrado)
        : null,
      claveVersion: connectionRecord.claveVersion,
      scopesOtorgados: connectionRecord.scopesOtorgados,
      estado: connectionRecord.estado as GoogleConnectionStateCode,
      conectadoEn: connectionRecord.conectadoEn,
      desconectadoEn: connectionRecord.desconectadoEn,
      ultimoError: connectionRecord.ultimoError,
    };
  }

  /**
   * Crea o actualiza (`UPSERT`) la conexión activa de Google Calendar para un estudiante,
   * almacenando el `refresh_token` cifrado en `BYTEA` junto con `clave_version` y `calendario_id`.
   *
   * @param {{
   *   usuarioId: string;
   *   googleEmail: string | null;
   *   calendarioId: string;
   *   refreshTokenCifrado: Buffer;
   *   claveVersion: number;
   *   scopesOtorgados: string[];
   * }} parameters Datos validados y cifrados de la nueva conexión.
   * @returns {Promise<StoredGoogleConnectionRow>} Registro persistido en `conexiones_google`.
   */
  public async upsertActiveConnection(parameters: {
    usuarioId: string;
    googleEmail: string | null;
    calendarioId: string;
    refreshTokenCifrado: Buffer;
    claveVersion: number;
    scopesOtorgados: string[];
  }): Promise<StoredGoogleConnectionRow> {
    let upsertedRecord = await prisma.conexionGoogle.upsert({
      where: { usuarioId: parameters.usuarioId },
      create: {
        usuarioId: parameters.usuarioId,
        googleEmail: parameters.googleEmail,
        calendarioId: parameters.calendarioId,
        refreshTokenCifrado: new Uint8Array(parameters.refreshTokenCifrado),
        claveVersion: parameters.claveVersion,
        scopesOtorgados: parameters.scopesOtorgados,
        estado: 'CONECTADA',
        conectadoEn: new Date(),
        desconectadoEn: null,
        ultimoError: null,
      },
      update: {
        googleEmail: parameters.googleEmail,
        calendarioId: parameters.calendarioId,
        refreshTokenCifrado: new Uint8Array(parameters.refreshTokenCifrado),
        claveVersion: parameters.claveVersion,
        scopesOtorgados: parameters.scopesOtorgados,
        estado: 'CONECTADA',
        conectadoEn: new Date(),
        desconectadoEn: null,
        ultimoError: null,
      },
    });

    return {
      id: upsertedRecord.id,
      usuarioId: upsertedRecord.usuarioId,
      googleEmail: upsertedRecord.googleEmail,
      calendarioId: upsertedRecord.calendarioId,
      refreshTokenCifrado: upsertedRecord.refreshTokenCifrado
        ? Buffer.from(upsertedRecord.refreshTokenCifrado)
        : null,
      claveVersion: upsertedRecord.claveVersion,
      scopesOtorgados: upsertedRecord.scopesOtorgados,
      estado: upsertedRecord.estado as GoogleConnectionStateCode,
      conectadoEn: upsertedRecord.conectadoEn,
      desconectadoEn: upsertedRecord.desconectadoEn,
      ultimoError: upsertedRecord.ultimoError,
    };
  }

  /**
   * Invoca la función nativa `fn_resincronizar_citas(p_usuario_id)` de PostgreSQL para encolar
   * las reservas futuras activas del estudiante tras conectar o reconectar su cuenta de Google.
   *
   * @param {string} usuarioId UUID del estudiante.
   * @returns {Promise<number>} Cantidad de citas futuras puestas en cola.
   */
  public async enqueueFutureReservationsOnConnect(
    usuarioId: string
  ): Promise<number> {
    let rows = await prisma.$queryRawUnsafe<Array<{ total_encoladas: number }>>(
      `SELECT fn_resincronizar_citas($1::uuid)::int AS total_encoladas;`,
      usuarioId
    );
    return Number(rows[0]?.total_encoladas ?? 0);
  }

  /**
   * Invoca `fn_desconectar_google(p_usuario_id)` en PostgreSQL para limpiar `refresh_token_cifrado` (`NULL`),
   * cambiar el estado a `'DESCONECTADA'` y marcar sincronizaciones pendientes como `'OMITIDA'`,
   * sin alterar las reservas del estudiante en UNAL-SPACE (HU-003 CA #5).
   *
   * @param {string} usuarioId UUID del estudiante que desconecta su cuenta.
   * @returns {Promise<void>} Promesa resuelta al completar la desconexión en base de datos.
   */
  public async executeDisconnectFunction(usuarioId: string): Promise<void> {
    await prisma.$executeRawUnsafe(
      `SELECT fn_desconectar_google($1::uuid);`,
      usuarioId
    );
  }

  /**
   * Obtiene una tarea pendiente específica de la cola Outbox (`sincronizaciones_calendario`) por `reservaId`.
   *
   * @param {string} reservaId UUID de la reserva recién creada, reprogramada o cancelada.
   * @returns {Promise<PendingOutboxTaskRow | null>} Tarea Outbox enriquecida o `null` si no aplica sincronización.
   */
  public async findOutboxTaskByReservationId(
    reservaId: string
  ): Promise<PendingOutboxTaskRow | null> {
    let rows = await prisma.$queryRawUnsafe<Array<Record<string, any>>>(
      `
      SELECT
        s.id::text AS sincronizacion_id,
        r.id::text AS reserva_id,
        r.usuario_id::text AS usuario_id,
        s.conexion_id::text AS conexion_id,
        s.google_event_id,
        s.accion::text AS accion,
        s.estado::text AS estado_sincronizacion,
        s.evento_existe,
        s.intentos::int AS intentos,
        s.version::int AS version,
        ('Cita UNAL-SPACE: ' || e.nombre) AS titulo_evento,
        concat_ws(', ', e.edificio, e.ubicacion) AS ubicacion_evento,
        r.fecha_inicio AS inicio_evento,
        r.fecha_fin AS fin_evento,
        'America/Bogota' AS zona_horaria,
        r.estado::text AS estado_reserva,
        e.codigo_interno AS espacio_codigo,
        e.nombre AS espacio_nombre,
        dd.nombre AS disciplina_nombre,
        c.calendario_id,
        c.refresh_token_cifrado,
        c.clave_version::int AS clave_version,
        c.estado::text AS estado_conexion
      FROM sincronizaciones_calendario s
      JOIN reservas r ON r.id = s.reserva_id
      JOIN espacios_deportivos e ON e.id = r.espacio_id
      JOIN disciplinas_deportivas dd ON dd.id = r.disciplina_id
      JOIN conexiones_google c ON c.id = s.conexion_id
      WHERE s.reserva_id = $1::uuid
      LIMIT 1;
      `,
      reservaId
    );

    if (rows.length === 0) {
      return null;
    }

    return this.mapRawRowToOutboxTask(rows[0]);
  }

  /**
   * Obtiene un lote de tareas vencidas en estado `'PENDIENTE'` (`proximo_reintento_en <= NOW()`)
   * para el barrido periódico del Worker Outbox en segundo plano.
   *
   * @param {number} batchLimit Cantidad máxima de filas a recuperar en el barrido.
   * @returns {Promise<PendingOutboxTaskRow[]>} Lista de tareas listas para procesar.
   */
  public async fetchDuePendingOutboxTasks(
    batchLimit: number = 20
  ): Promise<PendingOutboxTaskRow[]> {
    let rows = await prisma.$queryRawUnsafe<Array<Record<string, any>>>(
      `
      SELECT
        s.id::text AS sincronizacion_id,
        r.id::text AS reserva_id,
        r.usuario_id::text AS usuario_id,
        s.conexion_id::text AS conexion_id,
        s.google_event_id,
        s.accion::text AS accion,
        s.estado::text AS estado_sincronizacion,
        s.evento_existe,
        s.intentos::int AS intentos,
        s.version::int AS version,
        ('Cita UNAL-SPACE: ' || e.nombre) AS titulo_evento,
        concat_ws(', ', e.edificio, e.ubicacion) AS ubicacion_evento,
        r.fecha_inicio AS inicio_evento,
        r.fecha_fin AS fin_evento,
        'America/Bogota' AS zona_horaria,
        r.estado::text AS estado_reserva,
        e.codigo_interno AS espacio_codigo,
        e.nombre AS espacio_nombre,
        dd.nombre AS disciplina_nombre,
        c.calendario_id,
        c.refresh_token_cifrado,
        c.clave_version::int AS clave_version,
        c.estado::text AS estado_conexion
      FROM sincronizaciones_calendario s
      JOIN reservas r ON r.id = s.reserva_id
      JOIN espacios_deportivos e ON e.id = r.espacio_id
      JOIN disciplinas_deportivas dd ON dd.id = r.disciplina_id
      JOIN conexiones_google c ON c.id = s.conexion_id
      WHERE s.id IN (
        SELECT id
        FROM sincronizaciones_calendario
        WHERE estado = 'PENDIENTE'
          AND proximo_reintento_en <= NOW()
        ORDER BY proximo_reintento_en ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      );
      `,
      batchLimit
    );

    return rows.map((rawRow) => this.mapRawRowToOutboxTask(rawRow));
  }

  /**
   * Mapea una fila cruda de PostgreSQL a `PendingOutboxTaskRow`.
   *
   * @param {Record<string, any>} rawRow Fila retornada por `$queryRawUnsafe`.
   * @returns {PendingOutboxTaskRow} Objeto tipado para el Worker Outbox.
   */
  private mapRawRowToOutboxTask(
    rawRow: Record<string, any>
  ): PendingOutboxTaskRow {
    return {
      sincronizacionId: String(rawRow.sincronizacion_id),
      reservaId: String(rawRow.reserva_id),
      usuarioId: String(rawRow.usuario_id),
      conexionId: String(rawRow.conexion_id),
      googleEventId: String(rawRow.google_event_id),
      accion: rawRow.accion as CalendarSyncActionCode,
      estadoSincronizacion:
        rawRow.estado_sincronizacion as CalendarSyncStateCode,
      eventoExiste: Boolean(rawRow.evento_existe),
      intentos: Number(rawRow.intentos ?? 0),
      version: Number(rawRow.version ?? 1),
      tituloEvento: String(rawRow.titulo_evento),
      ubicacionEvento: String(rawRow.ubicacion_evento || ''),
      inicioEvento: new Date(rawRow.inicio_evento),
      finEvento: new Date(rawRow.fin_evento),
      zonaHoraria: String(rawRow.zona_horaria || 'America/Bogota'),
      estadoReserva: String(rawRow.estado_reserva),
      espacioCodigo: String(rawRow.espacio_codigo),
      espacioNombre: String(rawRow.espacio_nombre),
      disciplinaNombre: String(rawRow.disciplina_nombre),
      calendarioId: rawRow.calendario_id ? String(rawRow.calendario_id) : null,
      refreshTokenCifrado: rawRow.refresh_token_cifrado
        ? Buffer.from(rawRow.refresh_token_cifrado)
        : null,
      claveVersion: Number(rawRow.clave_version ?? 1),
      estadoConexion: rawRow.estado_conexion as GoogleConnectionStateCode,
    };
  }

  /**
   * Registra una entrada de auditoría técnica en `sincronizacion_calendario_log`, incluyendo `duracion_ms`
   * para evidenciar la Prueba de Rendimiento (≤ 10 segundos) de HU-003 sin guardar tokens ni datos personales.
   *
   * @param {{
   *   sincronizacionId: string;
   *   accion: CalendarSyncActionCode;
   *   exitoso: boolean;
   *   httpStatus: number | null;
   *   errorCodigo: string | null;
   *   mensaje: string | null;
   *   duracionMs: number;
   * }} logEntry Datos del intento ejecutado.
   * @returns {Promise<void>} Promesa resuelta al insertar el log.
   */
  public async insertSynchronizationLog(logEntry: {
    sincronizacionId: string;
    accion: CalendarSyncActionCode;
    exitoso: boolean;
    httpStatus: number | null;
    errorCodigo: string | null;
    mensaje: string | null;
    duracionMs: number;
  }): Promise<void> {
    await prisma.sincronizacionCalendarioLog.create({
      data: {
        sincronizacionId: logEntry.sincronizacionId,
        accion: logEntry.accion,
        exitoso: logEntry.exitoso,
        httpStatus: logEntry.httpStatus,
        errorCodigo: logEntry.errorCodigo,
        mensaje: logEntry.mensaje,
        duracionMs: Math.max(0, Math.round(logEntry.duracionMs)),
      },
    });
  }

  /**
   * Marca una sincronización como `'SINCRONIZADA'` usando control de concurrencia optimista (`version`),
   * de modo que si la cita fue modificada mientras se hablaba con Google, no sobrescriba el nuevo cambio pendiente.
   *
   * @param {{
   *   sincronizacionId: string;
   *   expectedVersion: number;
   *   accionEjecutada: CalendarSyncActionCode;
   * }} parameters Identificador, versión leída y acción completada.
   * @returns {Promise<boolean>} `true` si la versión coincidió y quedó marcada como `SINCRONIZADA`.
   */
  public async markOutboxTaskSynchronized(parameters: {
    sincronizacionId: string;
    expectedVersion: number;
    accionEjecutada: CalendarSyncActionCode;
  }): Promise<boolean> {
    let eventStillExistsInGoogle = parameters.accionEjecutada !== 'ELIMINAR';

    let affectedRows = await prisma.$executeRawUnsafe(
      `
      UPDATE sincronizaciones_calendario
      SET estado = 'SINCRONIZADA',
          evento_existe = $3,
          sincronizado_en = NOW(),
          ultimo_intento_en = NOW(),
          proximo_reintento_en = NULL,
          intentos = intentos + 1,
          ultimo_error_codigo = NULL,
          ultimo_error_mensaje = NULL
      WHERE id = $1::uuid
        AND version = $2;
      `,
      parameters.sincronizacionId,
      parameters.expectedVersion,
      eventStillExistsInGoogle
    );

    return affectedRows > 0;
  }

  /**
   * Programa un reintento con espera exponencial (`baseSeconds * 2^intentos`) o marca la cita como `'ERROR'`
   * (`"No sincronizada con Google Calendar"`) cuando se alcanzan los reintentos máximos (HU-003 Errores #3, #4 y #6).
   *
   * @param {{
   *   sincronizacionId: string;
   *   expectedVersion: number;
   *   currentAttempts: number;
   *   maxRetries: number;
   *   baseRetrySeconds: number;
   *   errorCodigo: string;
   *   errorMensaje: string;
   * }} parameters Parámetros de backoff exponencial y código de error.
   * @returns {Promise<CalendarSyncStateCode>} Nuevo estado asignado (`PENDIENTE` o `ERROR`).
   */
  public async scheduleRetryOrMarkFailed(parameters: {
    sincronizacionId: string;
    expectedVersion: number;
    currentAttempts: number;
    maxRetries: number;
    baseRetrySeconds: number;
    errorCodigo: string;
    errorMensaje: string;
  }): Promise<CalendarSyncStateCode> {
    let nextAttemptNumber = parameters.currentAttempts + 1;
    let exhaustedRetries = nextAttemptNumber >= parameters.maxRetries;

    if (exhaustedRetries) {
      await prisma.$executeRawUnsafe(
        `
        UPDATE sincronizaciones_calendario
        SET estado = 'ERROR',
            intentos = $3,
            ultimo_intento_en = NOW(),
            proximo_reintento_en = NULL,
            ultimo_error_codigo = $4,
            ultimo_error_mensaje = $5
        WHERE id = $1::uuid
          AND version = $2;
        `,
        parameters.sincronizacionId,
        parameters.expectedVersion,
        nextAttemptNumber,
        parameters.errorCodigo,
        parameters.errorMensaje
      );
      return 'ERROR';
    }

    let backoffDelaySeconds =
      parameters.baseRetrySeconds * Math.pow(2, parameters.currentAttempts);

    await prisma.$executeRawUnsafe(
      `
      UPDATE sincronizaciones_calendario
      SET estado = 'PENDIENTE',
          intentos = $3,
          ultimo_intento_en = NOW(),
          proximo_reintento_en = NOW() + ($4::int * INTERVAL '1 second'),
          ultimo_error_codigo = $5,
          ultimo_error_mensaje = $6
      WHERE id = $1::uuid
        AND version = $2;
      `,
      parameters.sincronizacionId,
      parameters.expectedVersion,
      nextAttemptNumber,
      backoffDelaySeconds,
      parameters.errorCodigo,
      parameters.errorMensaje
    );

    return 'PENDIENTE';
  }

  /**
   * Marca tanto la conexión del estudiante como sus sincronizaciones pendientes en `'RECONEXION_REQUERIDA'`
   * cuando Google informa `401` o `invalid_grant` (acceso revocado o expirado, HU-003 Error #2).
   *
   * @param {string} conexionId UUID de `conexiones_google`.
   * @param {string} errorCodigo Código técnico del rechazo de autorización.
   * @returns {Promise<void>} Promesa resuelta tras actualizar la conexión y sus tareas.
   */
  public async markConnectionRequiresReconnection(
    conexionId: string,
    errorCodigo: string
  ): Promise<void> {
    await prisma.$transaction([
      prisma.$executeRawUnsafe(
        `
        UPDATE conexiones_google
        SET estado = 'RECONEXION_REQUERIDA',
            ultimo_error = $2
        WHERE id = $1::uuid;
        `,
        conexionId,
        errorCodigo
      ),
      prisma.$executeRawUnsafe(
        `
        UPDATE sincronizaciones_calendario
        SET estado = 'RECONEXION_REQUERIDA',
            proximo_reintento_en = NULL,
            ultimo_error_codigo = $2
        WHERE conexion_id = $1::uuid
          AND estado IN ('PENDIENTE', 'ERROR');
        `,
        conexionId,
        errorCodigo
      ),
    ]);
  }

  /**
   * Reactiva manualmente una cita en estado `'ERROR'` o `'PENDIENTE'` o sin fila previa para que el botón
   * `"Reintentar"` de la UI vuelva a sincronizarla de inmediato con Google Calendar (HU-003 Error #6).
   *
   * @param {string} reservaId UUID de la reserva a reintentar.
   * @param {string} usuarioId UUID del estudiante autenticado dueño de la reserva.
   * @returns {Promise<boolean>} `true` si la cita quedó encolada en estado `PENDIENTE`.
   */
  public async resetSyncTaskForManualRetry(
    reservaId: string,
    usuarioId: string
  ): Promise<boolean> {
    let affectedRows = await prisma.$executeRawUnsafe(
      `
      INSERT INTO sincronizaciones_calendario
        (reserva_id, conexion_id, google_event_id, accion, estado, proximo_reintento_en)
      SELECT
        r.id,
        c.id,
        replace(r.id::text, '-', ''),
        CASE WHEN r.estado = 'CANCELADA' THEN 'ELIMINAR'::accion_sincronizacion ELSE 'CREAR'::accion_sincronizacion END,
        'PENDIENTE'::estado_sincronizacion,
        NOW()
      FROM reservas r
      JOIN conexiones_google c ON c.usuario_id = r.usuario_id AND c.estado = 'CONECTADA'
      WHERE r.id = $1::uuid
        AND r.usuario_id = $2::uuid
      ON CONFLICT (reserva_id) DO UPDATE SET
        conexion_id = EXCLUDED.conexion_id,
        accion = CASE
          WHEN EXCLUDED.accion = 'ELIMINAR' THEN 'ELIMINAR'::accion_sincronizacion
          WHEN sincronizaciones_calendario.evento_existe THEN 'ACTUALIZAR'::accion_sincronizacion
          ELSE 'CREAR'::accion_sincronizacion
        END,
        estado = 'PENDIENTE',
        intentos = 0,
        proximo_reintento_en = NOW(),
        ultimo_error_codigo = NULL,
        ultimo_error_mensaje = NULL,
        version = sincronizaciones_calendario.version + 1;
      `,
      reservaId,
      usuarioId
    );

    return affectedRows > 0;
  }

  /**
   * Lista las citas/reservas del estudiante enriquecidas con `v_sincronizacion_citas` para mostrar
   * en la interfaz su estado de sincronización con Google Calendar y acciones de respaldo (`.ics` / enlace).
   *
   * @param {string} usuarioId UUID del estudiante autenticado.
   * @returns {Promise<StudentReservationViewRow[]>} Lista ordenada de reservas activas/recientes del estudiante.
   */
  public async findStudentReservationsWithSyncStatus(
    usuarioId: string
  ): Promise<StudentReservationViewRow[]> {
    let rows = await prisma.$queryRawUnsafe<Array<Record<string, any>>>(
      `
      SELECT
        r.id::text AS reserva_id,
        r.espacio_id::text AS espacio_id,
        e.codigo_interno AS espacio_codigo,
        e.nombre AS espacio_nombre,
        concat_ws(', ', e.edificio, e.ubicacion) AS ubicacion_evento,
        dd.nombre AS disciplina_nombre,
        r.estado::text AS estado_reserva,
        r.fecha_inicio,
        r.fecha_fin,
        to_char(r.fecha_inicio AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD') AS fecha_local,
        to_char(r.fecha_inicio AT TIME ZONE 'America/Bogota', 'HH24:MI') AS hora_inicio_local,
        to_char(r.fecha_fin AT TIME ZONE 'America/Bogota', 'HH24:MI') AS hora_fin_local,
        v.sincronizacion_id::text AS sincronizacion_id,
        v.google_event_id,
        v.estado_sincronizacion::text AS estado_sincronizacion,
        v.texto_ui,
        v.intentos::int AS intentos,
        s.ultimo_error_mensaje,
        s.sincronizado_en
      FROM reservas r
      JOIN espacios_deportivos e ON e.id = r.espacio_id
      JOIN disciplinas_deportivas dd ON dd.id = r.disciplina_id
      LEFT JOIN v_sincronizacion_citas v ON v.reserva_id = r.id
      LEFT JOIN sincronizaciones_calendario s ON s.reserva_id = r.id
      WHERE r.usuario_id = $1::uuid
        AND r.estado IN ('PENDIENTE', 'CONFIRMADA')
      ORDER BY r.fecha_inicio ASC;
      `,
      usuarioId
    );

    return rows.map((rawRow) => ({
      reservaId: String(rawRow.reserva_id),
      espacioId: String(rawRow.espacio_id),
      espacioCodigo: String(rawRow.espacio_codigo),
      espacioNombre: String(rawRow.espacio_nombre),
      ubicacionEvento: String(rawRow.ubicacion_evento || ''),
      disciplinaNombre: String(rawRow.disciplina_nombre),
      estadoReserva: String(rawRow.estado_reserva),
      fechaInicio: new Date(rawRow.fecha_inicio),
      fechaFin: new Date(rawRow.fecha_fin),
      fechaLocal: String(rawRow.fecha_local),
      horaInicioLocal: String(rawRow.hora_inicio_local),
      horaFinLocal: String(rawRow.hora_fin_local),
      sincronizacionId: rawRow.sincronizacion_id
        ? String(rawRow.sincronizacion_id)
        : null,
      googleEventId: rawRow.google_event_id
        ? String(rawRow.google_event_id)
        : null,
      estadoSincronizacion: rawRow.estado_sincronizacion
        ? (String(rawRow.estado_sincronizacion) as CalendarSyncStateCode)
        : null,
      textoUi: rawRow.texto_ui ? String(rawRow.texto_ui) : null,
      intentos:
        rawRow.intentos !== null && rawRow.intentos !== undefined
          ? Number(rawRow.intentos)
          : null,
      ultimoErrorMensaje: rawRow.ultimo_error_mensaje
        ? String(rawRow.ultimo_error_mensaje)
        : null,
      sincronizadoEn: rawRow.sincronizado_en
        ? new Date(rawRow.sincronizado_en)
        : null,
    }));
  }

  /**
   * Busca los datos de una reserva específica para generar su archivo `.ics` o enlace de plantilla (CA #6).
   *
   * @param {string} reservaId UUID de la reserva.
   * @returns {Promise<{
   *   reservaId: string;
   *   espacioCodigo: string;
   *   espacioNombre: string;
   *   ubicacionTexto: string;
   *   disciplinaNombre: string;
   *   fechaInicio: Date;
   *   fechaFin: Date;
   * } | null>} Datos de la cita o `null` si no existe.
   */
  public async findReservationForCalendarExport(reservaId: string): Promise<{
    reservaId: string;
    espacioCodigo: string;
    espacioNombre: string;
    ubicacionTexto: string;
    disciplinaNombre: string;
    fechaInicio: Date;
    fechaFin: Date;
  } | null> {
    let rows = await prisma.$queryRawUnsafe<Array<Record<string, any>>>(
      `
      SELECT
        r.id::text AS reserva_id,
        e.codigo_interno AS espacio_codigo,
        e.nombre AS espacio_nombre,
        concat_ws(', ', e.edificio, e.ubicacion) AS ubicacion_texto,
        dd.nombre AS disciplina_nombre,
        r.fecha_inicio,
        r.fecha_fin
      FROM reservas r
      JOIN espacios_deportivos e ON e.id = r.espacio_id
      JOIN disciplinas_deportivas dd ON dd.id = r.disciplina_id
      WHERE r.id = $1::uuid
      LIMIT 1;
      `,
      reservaId
    );

    if (rows.length === 0) {
      return null;
    }

    let row = rows[0];
    return {
      reservaId: String(row.reserva_id),
      espacioCodigo: String(row.espacio_codigo),
      espacioNombre: String(row.espacio_nombre),
      ubicacionTexto: String(row.ubicacion_texto || ''),
      disciplinaNombre: String(row.disciplina_nombre),
      fechaInicio: new Date(row.fecha_inicio),
      fechaFin: new Date(row.fecha_fin),
    };
  }
}
