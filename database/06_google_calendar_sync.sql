-- ============================================================================
-- UNAL SPACE - 06_google_calendar_sync.sql
-- REQ-03 / HU-003: Sincronizacion de citas (reservas) con Google Calendar
-- Motor: PostgreSQL 16+  |  Zona horaria de negocio: America/Bogota
--
-- Orden de ejecucion: DESPUES de 01..05 (depende de usuarios, reservas,
-- espacios_deportivos y del tipo estado_reserva).
--
-- ESTADO: BORRADOR PENDIENTE DE REVISION. No ejecutado contra un servidor
-- PostgreSQL por quien lo redacto; probar primero en una base de desarrollo.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. TIPOS ENUMERADOS
-- ----------------------------------------------------------------------------

-- Estado de la conexion del estudiante con su cuenta de Google.
CREATE TYPE estado_conexion_google AS ENUM (
    'CONECTADA',             -- HU-003 #1: "Conectado"
    'RECONEXION_REQUERIDA',  -- HU-003 error 2: token revocado o expirado
    'DESCONECTADA'           -- HU-003 #5: "No conectado"
);

-- Estado de la sincronizacion de UNA cita.
CREATE TYPE estado_sincronizacion AS ENUM (
    'PENDIENTE',             -- en cola o esperando reintento
    'SINCRONIZADA',          -- el evento ya refleja la cita
    'ERROR',                 -- se agotaron los reintentos ("No sincronizada")
    'RECONEXION_REQUERIDA',  -- el acceso a Google ya no es valido
    'OMITIDA'                -- el estudiante desconecto la cuenta
);

-- Operacion que debe ejecutar el worker contra Google Calendar API.
CREATE TYPE accion_sincronizacion AS ENUM (
    'CREAR',        -- events.insert
    'ACTUALIZAR',   -- events.patch
    'ELIMINAR'      -- events.delete
);


-- ----------------------------------------------------------------------------
-- 2. FUNCION AUXILIAR: actualizado_en
--    (Nombre propio para no depender de la funcion de 03_triggers.
--     Si ya tienen una equivalente, pueden reutilizarla.)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_sync_actualizado_en()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    NEW.actualizado_en := NOW();
    RETURN NEW;
END;
$$;


-- ----------------------------------------------------------------------------
-- 3. TABLA conexiones_google  (1 estudiante : 0..1 conexion)
-- ----------------------------------------------------------------------------
CREATE TABLE conexiones_google (
    id                    UUID                    PRIMARY KEY DEFAULT uuid_generate_v4(),
    usuario_id            UUID                    NOT NULL UNIQUE
                              REFERENCES usuarios (id) ON DELETE CASCADE,
    google_email          VARCHAR(150),           -- cuenta vinculada (se muestra en la UI)
    calendario_id         VARCHAR(255),           -- id del calendario secundario "UNAL-SPACE"
    refresh_token_cifrado BYTEA,                  -- NUNCA en texto plano; NULL al desconectar
    clave_version         SMALLINT                NOT NULL DEFAULT 1,  -- version de la clave de cifrado (rotacion)
    scopes_otorgados      TEXT[]                  NOT NULL DEFAULT '{}',
    estado                estado_conexion_google  NOT NULL DEFAULT 'CONECTADA',
    conectado_en          TIMESTAMPTZ             NOT NULL DEFAULT NOW(),
    desconectado_en       TIMESTAMPTZ,
    ultimo_error          TEXT,
    creado_en             TIMESTAMPTZ             NOT NULL DEFAULT NOW(),
    actualizado_en        TIMESTAMPTZ             NOT NULL DEFAULT NOW(),

    -- Una conexion activa debe tener token y calendario.
    CONSTRAINT ck_conexion_activa_completa
        CHECK (estado <> 'CONECTADA'
               OR (refresh_token_cifrado IS NOT NULL AND calendario_id IS NOT NULL)),

    -- Al desconectar no se conserva ninguna credencial.
    CONSTRAINT ck_conexion_desconectada_sin_token
        CHECK (estado <> 'DESCONECTADA' OR refresh_token_cifrado IS NULL)
);

COMMENT ON TABLE  conexiones_google IS
    'REQ-03: vinculo OAuth entre un estudiante y su cuenta de Google. No guarda access tokens (viven minutos, solo en memoria/cache del backend).';
COMMENT ON COLUMN conexiones_google.refresh_token_cifrado IS
    'Cifrado a nivel de aplicacion (clave fuera de la BD). Nunca se registra en logs.';
COMMENT ON COLUMN conexiones_google.clave_version IS
    'Version de la clave usada para cifrar; permite rotarla sin perder tokens.';

CREATE TRIGGER trg_conexiones_google_actualizado
    BEFORE UPDATE ON conexiones_google
    FOR EACH ROW EXECUTE FUNCTION fn_sync_actualizado_en();


-- ----------------------------------------------------------------------------
-- 4. TABLA sincronizaciones_calendario  (1 reserva : 0..1 sincronizacion)
--    Actua a la vez como ESTADO de la cita y COLA de trabajo (patron outbox).
-- ----------------------------------------------------------------------------
CREATE TABLE sincronizaciones_calendario (
    id                    UUID                   PRIMARY KEY DEFAULT uuid_generate_v4(),
    reserva_id            UUID                   NOT NULL UNIQUE
                              REFERENCES reservas (id) ON DELETE CASCADE,
    conexion_id           UUID                   NOT NULL
                              REFERENCES conexiones_google (id) ON DELETE CASCADE,
    -- ID determinista del evento en Google: UUID de la reserva sin guiones.
    -- Google acepta ids con caracteres a-v y 0-9 (5 a 1024 caracteres);
    -- los hex 0-9a-f cumplen. Garantiza idempotencia (409 = ya existe).
    google_event_id       VARCHAR(64)            NOT NULL,
    accion                accion_sincronizacion  NOT NULL,
    estado                estado_sincronizacion  NOT NULL DEFAULT 'PENDIENTE',
    evento_existe         BOOLEAN                NOT NULL DEFAULT FALSE,
    intentos              SMALLINT               NOT NULL DEFAULT 0,
    proximo_reintento_en  TIMESTAMPTZ,
    ultimo_intento_en     TIMESTAMPTZ,
    sincronizado_en       TIMESTAMPTZ,
    ultimo_error_codigo   VARCHAR(60),           -- ej. '403_rateLimitExceeded', '401_invalid_grant'
    ultimo_error_mensaje  TEXT,
    -- Se incrementa cada vez que la cita cambia mientras hay trabajo en curso.
    -- El worker solo marca SINCRONIZADA si la version no cambio (ver notas).
    version               INT                    NOT NULL DEFAULT 1,
    creado_en             TIMESTAMPTZ            NOT NULL DEFAULT NOW(),
    actualizado_en        TIMESTAMPTZ            NOT NULL DEFAULT NOW(),

    CONSTRAINT ck_sync_event_id_formato
        CHECK (google_event_id ~ '^[a-v0-9]{5,64}$'),
    CONSTRAINT ck_sync_intentos
        CHECK (intentos >= 0),
    CONSTRAINT ck_sync_pendiente_con_reintento
        CHECK (estado <> 'PENDIENTE' OR proximo_reintento_en IS NOT NULL)
);

COMMENT ON TABLE sincronizaciones_calendario IS
    'REQ-03: una fila por cita sincronizable. Sirve de estado (lo que ve el estudiante) y de cola (lo que procesa el worker).';

-- Cola: el worker busca solo lo pendiente y vencido.
CREATE INDEX idx_sync_pendientes
    ON sincronizaciones_calendario (proximo_reintento_en)
    WHERE estado = 'PENDIENTE';

CREATE INDEX idx_sync_conexion
    ON sincronizaciones_calendario (conexion_id);

CREATE TRIGGER trg_sync_actualizado
    BEFORE UPDATE ON sincronizaciones_calendario
    FOR EACH ROW EXECUTE FUNCTION fn_sync_actualizado_en();


-- ----------------------------------------------------------------------------
-- 5. TABLA sincronizacion_calendario_log  (historial de intentos)
--    Misma filosofia que auditoria_reservas: registro de lo ocurrido.
-- ----------------------------------------------------------------------------
CREATE TABLE sincronizacion_calendario_log (
    id                UUID                   PRIMARY KEY DEFAULT uuid_generate_v4(),
    sincronizacion_id UUID                   NOT NULL
                          REFERENCES sincronizaciones_calendario (id) ON DELETE CASCADE,
    accion            accion_sincronizacion  NOT NULL,
    exitoso           BOOLEAN                NOT NULL,
    http_status       SMALLINT,
    error_codigo      VARCHAR(60),
    mensaje           TEXT,                  -- sin tokens ni datos personales
    duracion_ms       INT,                   -- insumo de la "prueba de rendimiento" (<= 10 s)
    creado_en         TIMESTAMPTZ            NOT NULL DEFAULT NOW(),

    CONSTRAINT ck_log_duracion CHECK (duracion_ms IS NULL OR duracion_ms >= 0)
);

CREATE INDEX idx_sync_log_sincronizacion
    ON sincronizacion_calendario_log (sincronizacion_id, creado_en DESC);


-- ----------------------------------------------------------------------------
-- 6. TRIGGER: encolar sincronizacion cuando cambia una reserva
--    Es AFTER (igual que fn_auditar_estado_reserva): la fila de reservas ya
--    existe cuando se inserta la FK en sincronizaciones_calendario.
--    La sincronizacion NO ocurre aqui: solo se registra la intencion.
--    La llamada a Google la hace el worker, fuera de la transaccion.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_encolar_sync_calendario()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_conexion_id UUID;
    v_accion      accion_sincronizacion;
BEGIN
    -- Solo se sincroniza si el estudiante tiene una conexion vigente.
    SELECT c.id INTO v_conexion_id
    FROM conexiones_google c
    WHERE c.usuario_id = NEW.usuario_id
      AND c.estado = 'CONECTADA';

    IF v_conexion_id IS NULL THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.estado IN ('PENDIENTE', 'CONFIRMADA') THEN
            v_accion := 'CREAR';
        END IF;

    ELSIF TG_OP = 'UPDATE' THEN
        -- Cancelacion -> eliminar evento (HU-003 #4)
        IF NEW.estado = 'CANCELADA' AND OLD.estado IS DISTINCT FROM 'CANCELADA' THEN
            v_accion := 'ELIMINAR';
        -- Reprogramacion (cambio de horario o de espacio) -> actualizar (HU-003 #3)
        ELSIF NEW.estado IN ('PENDIENTE', 'CONFIRMADA')
              AND (NEW.fecha_inicio IS DISTINCT FROM OLD.fecha_inicio
                   OR NEW.fecha_fin    IS DISTINCT FROM OLD.fecha_fin
                   OR NEW.espacio_id   IS DISTINCT FROM OLD.espacio_id) THEN
            v_accion := 'ACTUALIZAR';
        END IF;
        -- FINALIZADA y NO_SHOW: la cita ya paso; el evento se deja como esta.
    END IF;

    IF v_accion IS NULL THEN
        RETURN NULL;
    END IF;

    -- Cancelar algo que nunca se sincronizo no genera trabajo.
    IF v_accion = 'ELIMINAR'
       AND NOT EXISTS (SELECT 1 FROM sincronizaciones_calendario s
                       WHERE s.reserva_id = NEW.id) THEN
        RETURN NULL;
    END IF;

    INSERT INTO sincronizaciones_calendario
        (reserva_id, conexion_id, google_event_id, accion, estado, proximo_reintento_en)
    VALUES
        (NEW.id, v_conexion_id, replace(NEW.id::text, '-', ''), v_accion,
         'PENDIENTE'::estado_sincronizacion, NOW())
    ON CONFLICT (reserva_id) DO UPDATE SET
        conexion_id          = EXCLUDED.conexion_id,
        -- Si el evento aun no existe en Google, "actualizar" equivale a "crear".
        accion               = CASE
                                   WHEN EXCLUDED.accion = 'ELIMINAR'
                                        THEN 'ELIMINAR'::accion_sincronizacion
                                   WHEN sincronizaciones_calendario.evento_existe
                                        THEN 'ACTUALIZAR'::accion_sincronizacion
                                   ELSE 'CREAR'::accion_sincronizacion
                               END,
        estado               = 'PENDIENTE',
        intentos             = 0,
        proximo_reintento_en = NOW(),
        ultimo_error_codigo  = NULL,
        ultimo_error_mensaje = NULL,
        version              = sincronizaciones_calendario.version + 1;

    RETURN NULL;  -- AFTER trigger: retorno ignorado
END;
$$;

CREATE TRIGGER trg_reservas_encolar_sync
    AFTER INSERT OR UPDATE ON reservas
    FOR EACH ROW EXECUTE FUNCTION fn_encolar_sync_calendario();


-- ----------------------------------------------------------------------------
-- 7. FUNCION: desconectar la cuenta de Google (HU-003 #5)
--    El backend primero revoca el token en Google y luego llama a esta funcion.
--    Las citas de UNAL-SPACE NO se tocan.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_desconectar_google(p_usuario_id UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
    v_conexion_id UUID;
BEGIN
    UPDATE conexiones_google
       SET estado                = 'DESCONECTADA',
           refresh_token_cifrado = NULL,
           desconectado_en       = NOW()
     WHERE usuario_id = p_usuario_id
    RETURNING id INTO v_conexion_id;

    IF v_conexion_id IS NULL THEN
        RETURN;
    END IF;

    UPDATE sincronizaciones_calendario
       SET estado               = 'OMITIDA',
           proximo_reintento_en = NULL
     WHERE conexion_id = v_conexion_id
       AND estado IN ('PENDIENTE', 'ERROR', 'RECONEXION_REQUERIDA');
END;
$$;


-- ----------------------------------------------------------------------------
-- 8. FUNCION: re-sincronizar citas futuras tras (re)conectar la cuenta
--    Cubre la Open Question #6 de REQ-03: al conectar, las citas futuras
--    ya existentes tambien se sincronizan. Si el equipo decide sincronizar
--    solo citas nuevas, basta con no llamar a esta funcion.
--    Devuelve cuantas citas quedaron en cola.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_resincronizar_citas(p_usuario_id UUID)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE
    v_filas INT;
BEGIN
    INSERT INTO sincronizaciones_calendario
        (reserva_id, conexion_id, google_event_id, accion, estado, proximo_reintento_en)
    SELECT r.id, c.id, replace(r.id::text, '-', ''),
           'CREAR'::accion_sincronizacion, 'PENDIENTE'::estado_sincronizacion, NOW()
    FROM reservas r
    JOIN conexiones_google c
      ON c.usuario_id = r.usuario_id
     AND c.estado = 'CONECTADA'
    WHERE r.usuario_id = p_usuario_id
      AND r.estado IN ('PENDIENTE', 'CONFIRMADA')
      AND r.fecha_fin > NOW()
    ON CONFLICT (reserva_id) DO UPDATE SET
        conexion_id          = EXCLUDED.conexion_id,
        accion               = CASE
                                   WHEN sincronizaciones_calendario.evento_existe
                                        THEN 'ACTUALIZAR'::accion_sincronizacion
                                   ELSE 'CREAR'::accion_sincronizacion
                               END,
        estado               = 'PENDIENTE',
        intentos             = 0,
        proximo_reintento_en = NOW(),
        ultimo_error_codigo  = NULL,
        ultimo_error_mensaje = NULL,
        version              = sincronizaciones_calendario.version + 1
    WHERE sincronizaciones_calendario.estado <> 'SINCRONIZADA';

    GET DIAGNOSTICS v_filas = ROW_COUNT;
    RETURN v_filas;
END;
$$;


-- ----------------------------------------------------------------------------
-- 9. VISTA: estado de sincronizacion de cada cita (para la UI y para el worker)
--    - textos_ui: coinciden con HU-003 (Manejo de Errores)
--    - titulo/ubicacion/inicio/fin: datos con los que se arma el evento
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_sincronizacion_citas AS
SELECT
    s.id                      AS sincronizacion_id,
    r.id                      AS reserva_id,
    r.usuario_id,
    s.conexion_id,
    s.google_event_id,
    s.accion,
    s.estado                  AS estado_sincronizacion,
    s.evento_existe,
    s.intentos,
    s.proximo_reintento_en,
    s.version,
    CASE s.estado
        WHEN 'SINCRONIZADA'         THEN 'Sincronizada'
        WHEN 'PENDIENTE'            THEN 'Sincronización pendiente'
        WHEN 'ERROR'                THEN 'No sincronizada con Google Calendar'
        WHEN 'RECONEXION_REQUERIDA' THEN 'Reconexión requerida'
        WHEN 'OMITIDA'              THEN 'No sincronizada (cuenta desconectada)'
    END                       AS texto_ui,
    -- Datos del evento (se leen siempre de la reserva: fuente de verdad)
    'Cita UNAL-SPACE: ' || e.nombre                         AS titulo_evento,
    concat_ws(', ', e.edificio, e.ubicacion)                AS ubicacion_evento,
    r.fecha_inicio            AS inicio_evento,
    r.fecha_fin               AS fin_evento,
    'America/Bogota'          AS zona_horaria,
    r.estado                  AS estado_reserva,
    e.codigo_interno          AS espacio_codigo,
    dd.nombre                 AS disciplina_nombre,
    s.ultimo_error_codigo,
    s.ultimo_error_mensaje,
    s.sincronizado_en
FROM reservas r
JOIN espacios_deportivos e ON e.id = r.espacio_id
JOIN disciplinas_deportivas dd ON dd.id = r.disciplina_id
LEFT JOIN sincronizaciones_calendario s ON s.reserva_id = r.id;

COMMIT;

-- ============================================================================
-- CONSULTAS DE REFERENCIA (no se ejecutan; para el worker y para pruebas)
-- ============================================================================
--
-- (a) Tomar trabajo pendiente sin que dos workers tomen la misma fila:
--
--   SELECT * FROM v_sincronizacion_citas v
--   WHERE v.sincronizacion_id IN (
--       SELECT id FROM sincronizaciones_calendario
--       WHERE estado = 'PENDIENTE' AND proximo_reintento_en <= NOW()
--       ORDER BY proximo_reintento_en
--       LIMIT 20
--       FOR UPDATE SKIP LOCKED
--   );
--
-- (b) Marcar exito SOLO si la cita no cambio mientras se llamaba a Google:
--
--   UPDATE sincronizaciones_calendario
--      SET estado = 'SINCRONIZADA', evento_existe = (accion <> 'ELIMINAR'),
--          sincronizado_en = NOW(), ultimo_intento_en = NOW(),
--          intentos = intentos + 1,
--          ultimo_error_codigo = NULL, ultimo_error_mensaje = NULL
--    WHERE id = :id AND version = :version_leida;
--   -- 0 filas afectadas => llego un cambio nuevo; queda PENDIENTE y se reprocesa.
--
-- (c) Reintento con espera exponencial (ejemplo: 30 s, 60 s, 120 s ...):
--
--   UPDATE sincronizaciones_calendario
--      SET intentos = intentos + 1, ultimo_intento_en = NOW(),
--          proximo_reintento_en = NOW() + (INTERVAL '30 seconds' * power(2, intentos)),
--          ultimo_error_codigo = :codigo, ultimo_error_mensaje = :mensaje
--    WHERE id = :id AND version = :version_leida;
--
-- (d) Agotados los reintentos (N definido por el equipo):
--
--   UPDATE sincronizaciones_calendario
--      SET estado = 'ERROR', proximo_reintento_en = NULL
--    WHERE id = :id AND intentos >= :max_intentos;
--
-- (e) Token revocado (401 / invalid_grant):
--
--   UPDATE conexiones_google SET estado = 'RECONEXION_REQUERIDA',
--          ultimo_error = :codigo WHERE id = :conexion_id;
--   UPDATE sincronizaciones_calendario SET estado = 'RECONEXION_REQUERIDA',
--          proximo_reintento_en = NULL
--    WHERE conexion_id = :conexion_id AND estado = 'PENDIENTE';
-- ============================================================================
