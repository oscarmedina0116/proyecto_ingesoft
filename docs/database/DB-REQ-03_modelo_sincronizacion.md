# [DB] Modelo de datos — Sincronización de citas con Google Calendar (REQ-03)

| | |
|---|---|
| **Status** | Draft — pendiente de revisión |
| **Team / Author(s)** | Oscar Andres Andrade Medina, Oscar David Ariza Rojas, David Fernando Ordoñez Pérez, Juan Sebastián Rodríguez León |
| **Date** | 01 de Diciembre de 2026 |
| **Linked** | REQ-03, HU-003, Jira UNAL-12 |
| **Script** | `06_google_calendar_sync.sql` (se ejecuta después de `01`–`05`) |
| **Motor** | PostgreSQL 16+ · zona horaria de negocio `America/Bogota` |

---

## 1. Qué resuelve este cambio y por qué

REQ-03 pide que la cita agendada en UNAL-SPACE aparezca en el Google Calendar del estudiante. La base de datos necesita responder tres preguntas:

1. **¿Qué estudiante conectó su cuenta de Google?** → `conexiones_google`
2. **¿Qué trabajo hay que enviar a Google para cada cita, y cómo va?** → `sincronizaciones_calendario`
3. **¿Qué pasó en cada intento (para depurar y sustentar)?** → `sincronizacion_calendario_log`

**Decisión central:** la sincronización **no ocurre dentro de la base de datos**. El trigger solo registra la *intención* ("esta cita hay que crearla/actualizarla/borrarla en Google"), y un *worker* del backend hace la llamada a la API fuera de la transacción. Es el patrón **outbox**. Se hace así porque:

- Si Google falla o tarda, la reserva **no se cae** (HU-003: "la cita se agenda igual").
- Una transacción de base de datos no debe esperar a un servicio externo.
- Los reintentos y los errores quedan registrados y se pueden consultar.

---

## 2. Cómo encaja con el esquema que ya tienen

Revisé `documentacion_bd_unal_space.tex`. El diseño nuevo **sigue sus convenciones**: UUID con `uuid_generate_v4()`, nombres en español y `snake_case`, tablas en plural, `creado_en`/`actualizado_en`, ENUMs, triggers `AFTER` que retornan `NULL` (igual que `fn_auditar_estado_reserva`) y FKs con `ON DELETE` justificado.

```mermaid
erDiagram
    usuarios ||--o| conexiones_google : "conecta (0..1)"
    usuarios ||--o{ reservas : "agenda"
    reservas ||--o| sincronizaciones_calendario : "se sincroniza (0..1)"
    conexiones_google ||--o{ sincronizaciones_calendario : "usa"
    sincronizaciones_calendario ||--o{ sincronizacion_calendario_log : "registra"
    espacios_deportivos ||--o{ reservas : "es reservado"

    conexiones_google {
        uuid id PK
        uuid usuario_id FK "UNIQUE"
        varchar google_email
        varchar calendario_id
        bytea refresh_token_cifrado
        smallint clave_version
        text_array scopes_otorgados
        estado_conexion_google estado
        timestamptz conectado_en
        timestamptz desconectado_en
    }
    sincronizaciones_calendario {
        uuid id PK
        uuid reserva_id FK "UNIQUE"
        uuid conexion_id FK
        varchar google_event_id
        accion_sincronizacion accion
        estado_sincronizacion estado
        boolean evento_existe
        smallint intentos
        timestamptz proximo_reintento_en
        int version
    }
    sincronizacion_calendario_log {
        uuid id PK
        uuid sincronizacion_id FK
        accion_sincronizacion accion
        boolean exitoso
        smallint http_status
        int duracion_ms
    }
```

| FK | Origen → Destino | On Delete | Justificación |
|---|---|---|---|
| `usuario_id` | conexiones_google → usuarios | CASCADE | Si el usuario se elimina, desaparecen sus credenciales (privacidad). |
| `reserva_id` | sincronizaciones_calendario → reservas | CASCADE | Es un dato derivado de la reserva (como `auditoria_reservas`). |
| `conexion_id` | sincronizaciones_calendario → conexiones_google | CASCADE | Sin conexión no tiene sentido el estado de sincronización. |
| `sincronizacion_id` | sincronizacion_calendario_log → sincronizaciones_calendario | CASCADE | El historial pertenece a la sincronización. |

---

## 3. Decisiones de diseño (para sustentar)

| # | Decisión | Por qué |
|---|---|---|
| 1 | **Tokens: solo guardamos el *refresh token*, cifrado** (`BYTEA`). El *access token* no se guarda. | El access token dura minutos y se renueva con el refresh token. Menos datos sensibles guardados = menos riesgo. |
| 2 | **El cifrado se hace en la aplicación**, con clave fuera de la BD; `clave_version` permite rotarla. | Si alguien obtiene un volcado de la base, no obtiene tokens utilizables. |
| 3 | **Al desconectar, el token se borra** (`ck_conexion_desconectada_sin_token`). | HU-003 #5: revocar y no conservar acceso. La restricción lo hace cumplir aunque el código falle. |
| 4 | **`google_event_id` = UUID de la reserva sin guiones.** | Google acepta IDs de evento con caracteres `a-v` y `0-9` (5 a 1024). Los dígitos hexadecimales cumplen. Al ser determinista, un reintento no duplica el evento (Google responde `409` si ya existe). |
| 5 | **Una fila de sincronización por cita** (`UNIQUE (reserva_id)`) que es a la vez *estado* y *cola*. | Más simple que dos tablas. El historial detallado va aparte, en el log. |
| 6 | **El worker lee los datos de la cita desde `reservas` al procesar, no desde la cola.** | La reserva es la fuente de verdad. Si hubo tres cambios seguidos, se envía el último estado, no tres veces. |
| 7 | **Columna `version`** para detectar cambios mientras el worker habla con Google. | Evita marcar como "Sincronizada" una cita que se reprogramó justo en ese momento (ver consulta *b* en el script). |
| 8 | **Columna `evento_existe`.** | Si la cita nunca llegó a Google, "actualizar" debe ser "crear". El trigger lo resuelve solo. |
| 9 | **Solo sincronizan las reservas `PENDIENTE` y `CONFIRMADA`.** `FINALIZADA` y `NO_SHOW` no generan trabajo; `CANCELADA` elimina el evento. | Es la misma definición de "reserva activa" que ya usa su restricción `EXCLUDE` anti-solapamiento. |
| 10 | **La reprogramación es un `UPDATE` de `fecha_inicio`/`fecha_fin`/`espacio_id`.** El trigger detecta el cambio. | Su esquema no tiene estado "REPROGRAMADA"; así no hay que cambiarlo. |
| 11 | **`SELECT … FOR UPDATE SKIP LOCKED`** para tomar trabajo. | Permite varios workers sin que dos procesen la misma cita. |
| 12 | **Vista `v_sincronizacion_citas`** con los textos de la UI y los datos del evento. | Un solo lugar para el estado que ve el estudiante y para armar el evento. |

---

## 4. Trazabilidad HU-003 → base de datos

| Criterio / error de HU-003 | Cómo lo respalda el modelo |
|---|---|
| **#1** Conexión y estado "Conectado" con cuenta vinculada | `conexiones_google.estado = 'CONECTADA'`, `google_email`, `calendario_id` (calendario "UNAL-SPACE"). |
| **#2** Cita nueva visible en Google | Trigger `trg_reservas_encolar_sync` (INSERT → `CREAR`); la vista entrega título, ubicación, inicio, fin y zona. |
| **#3** Reprogramación sin duplicados | UPDATE de fechas → `ACTUALIZAR`; mismo `google_event_id`. |
| **#4** Cancelación | Estado `CANCELADA` → `ELIMINAR`. |
| **#5** Desconexión | `fn_desconectar_google()`: estado `DESCONECTADA`, token en `NULL`, pendientes `OMITIDA`; las reservas no se tocan. |
| **#6** Alternativa sin conexión | No requiere BD: sin conexión el trigger no encola nada (`RETURN NULL`). |
| **Error 2:** acceso expirado o revocado | `estado = 'RECONEXION_REQUERIDA'` en conexión y sincronización (consulta *e*). |
| **Error 3:** fallo de conexión / **Error 4:** cuota | `PENDIENTE` + `proximo_reintento_en` con espera exponencial (consulta *c*). |
| **Error 6:** cita sin sincronizar | `ERROR` tras agotar reintentos; texto "No sincronizada con Google Calendar" en la vista. |
| **Error 5:** evento borrado en Google | Lo maneja el worker (ver §6.3); la BD solo registra el resultado en el log. |
| **Prueba de rendimiento** (≤ 10 s) | `sincronizacion_calendario_log.duracion_ms`. |
| **Prueba de idempotencia** | `UNIQUE (reserva_id)` + `google_event_id` determinista. |
| **Prueba de privacidad** | La vista solo expone nombre del espacio, ubicación y horas de la propia cita. |

---

## 5. Cómo probarlo

> El script no fue ejecutado contra un servidor PostgreSQL por quien lo redactó. **Pruébenlo primero en una base de desarrollo.**

1. Ejecutar `01`…`05` y luego `06_google_calendar_sync.sql` (DataGrip: *Run* sobre el script completo). Si algo falla, el `BEGIN … COMMIT` revierte todo.
2. Insertar una conexión de prueba (sin token real):
   ```sql
   INSERT INTO conexiones_google (usuario_id, google_email, calendario_id, refresh_token_cifrado)
   SELECT id, 'prueba@gmail.com', 'cal-demo', '\x00'::bytea
   FROM usuarios LIMIT 1;
   ```
3. Crear una reserva para ese usuario (usen una de las del seed como plantilla, respetando L–V, 06:00–21:00 y 1–2 h). Verificar:
   ```sql
   SELECT estado_sincronizacion, accion, texto_ui, titulo_evento, ubicacion_evento
   FROM v_sincronizacion_citas WHERE usuario_id = '<id>';
   -- Esperado: PENDIENTE / CREAR
   ```
4. Cambiar la hora de la reserva → `accion` debe seguir en `CREAR` (aún no existe en Google). Simular éxito con la consulta *b* del script y volver a cambiar la hora → debe pasar a `ACTUALIZAR`.
5. Cancelar la reserva → `ELIMINAR`.
6. `SELECT fn_desconectar_google('<usuario_id>');` → conexión `DESCONECTADA`, token `NULL`, pendientes `OMITIDA`.
7. Comprobar que las 3 reservas de `04_seed_data.sql` siguen insertándose sin errores (no hay conexiones, así que el trigger no debe encolar nada).

---

## 6. Puntos que hay que decidir o confirmar

### 6.1 Cambio necesario en REQ-03 / HU-003 (scopes)
HU-003 #1 pide mostrar **la cuenta de Google vinculada**, pero REQ-03 §7.2 solo pide el scope `calendar.app.created`, que no entrega el correo de la cuenta. Para llenar `google_email` hay que pedir además los scopes `openid` y `email`, que Google no clasifica como sensibles (confirmarlo en *Data Access* de Cloud Console). **Acción:** agregarlos en Cloud Console y actualizar REQ-03 §7.2.

### 6.2 Reglas de negocio: ya tienen varias, y están en su BD
Su documentación de base de datos contiene normas reales que **no figuran en REQ-01/02/03**, donde "Business Rule" aparece como N/A. Son candidatas a reglas de negocio documentadas (con la fuente real de cada una por confirmar):

| Candidata | Dónde está hoy |
|---|---|
| Solo correo institucional `@unal.edu.co` | `ck_usuario_correo_unal` |
| Reservas solo de lunes a viernes | `ck_reserva_dia_habil` |
| Horario 06:00–21:00 | `ck_reserva_horario_apertura` |
| Duración mínima 1 h y máxima 2 h | `ck_reserva_duracion` |
| Un espacio no admite dos reservas activas solapadas | `excl_reserva_sin_solapamiento` |
| Un estudiante no puede tener dos reservas activas solapadas | `fn_validar_reserva()` |
| La disciplina debe estar habilitada para el espacio | `fn_validar_reserva()` |

Estas reglas condicionan el evento (por ejemplo, la duración máxima de 2 h) y dan ejemplos reales para el campo *Business Rule(s)* de REQ-03. Recomiendo moverlas a un `BR-01…BR-07` en los REQ.

### 6.3 Detalle de Google para verificar en el *spike* (UNAL-3)
Tras un `events.delete`, el ID del evento **queda reservado** en Google (el evento pasa a estado "cancelled"). Por eso, para "recrear" un evento borrado a mano (HU-003, error 5), el worker debe: probar `patch` → si responde `404`, `insert` → si responde `409`, hacer `patch` con `status: "confirmed"`. Confirmen este comportamiento en el spike antes de programar el worker.

### 6.4 Brechas entre sus requerimientos y la BD actual
- **REQ-01 dice "canchas y laboratorios", la BD solo modela espacios deportivos** (`tipo_espacio` no tiene laboratorios). Hay que decidir si el alcance es solo deportivo o si hay que ampliar el modelo.
- **REQ-01 pide imagen representativa**, pero `espacios_deportivos` **no tiene columna de imagen** (por ejemplo `imagen_url`). Conviene agregarla (o documentarla como pendiente).
- **REQ-02 (disponibilidad)** ya tiene respuesta parcial en su BD: `fn_disponibilidad_espacio()` calcula "Disponible/Ocupado" a partir de `reservas`. Eso resuelve la *Open Question #1* de REQ-02 (la fuente del dato sería el agendamiento) y conviene anotarlo allí.
- **El módulo de agendamiento sí existe en la BD** (`reservas`). Eso desbloquea la dependencia que REQ-03 marcaba como "aún no especificada"; falta el requerimiento (REQ) que lo documente.

### 6.5 Supuestos que usé (confírmenlos)
1. Una sola cuenta de Google por estudiante (`UNIQUE (usuario_id)`).
2. Se sincronizan reservas `PENDIENTE` y `CONFIRMADA`; si prefieren solo `CONFIRMADA`, se ajusta el trigger.
3. Al conectar, se sincronizan también las citas futuras ya existentes (`fn_resincronizar_citas`). Si deciden que solo las nuevas (Open Question #6), no llamen esa función.
4. El log registra solo resultados técnicos; no se guardan tokens ni datos personales en `mensaje`.
5. Cifrado de tokens en la aplicación; la clave vive en una variable de entorno o gestor de secretos (UNAL-5).

---

## 7. Cómo integrarlo al repositorio

```
database/
├── 01_extensions_and_enums.sql
├── 02_schema_ddl.sql
├── 03_triggers_and_validations.sql
├── 04_seed_data.sql
├── 05_views_and_queries.sql
├── 06_google_calendar_sync.sql      ← nuevo
├── DB-UnalSpace.sql                 ← actualizar: agregar el contenido de 06 al final
└── docs/DB-REQ-03_modelo_sincronizacion.md   ← este documento
```

Commits sugeridos (uno por cambio lógico):

```bash
git checkout -b feat/UNAL-12-modelo-datos-google-calendar
git add 06_google_calendar_sync.sql
git commit -m "feat(db): agregar tablas y triggers de sincronización con Google Calendar [Draft]" \
  -m "Agrega conexiones_google, sincronizaciones_calendario y
sincronizacion_calendario_log, el trigger fn_encolar_sync_calendario
(patrón outbox) y las funciones fn_desconectar_google y
fn_resincronizar_citas.

Estado: PENDIENTE DE REVISIÓN. No ejecutado contra servidor PostgreSQL.

Refs: UNAL-12, REQ-03, HU-003"
git add DB-REQ-03_modelo_sincronizacion.md
git commit -m "docs(db): documentar modelo de sincronización con Google Calendar [Draft]" \
  -m "Incluye diagrama ER, decisiones de diseño, trazabilidad con HU-003,
guía de pruebas y puntos por decidir.

Estado: PENDIENTE DE REVISIÓN.

Refs: UNAL-12, REQ-03"
```
