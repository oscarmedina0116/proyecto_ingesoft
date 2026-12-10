# ADR-0005: Sincronización Unidireccional con Google Calendar API v3 mediante OAuth 2.0 + PKCE, Cifrado AES-256-GCM y Patrón Outbox

Autores:
 - Oscar David Ariza Rojas (@OarizaR)
 - Oscar Andrés Andrade Medina (@oscarmedina0116)
 - David Fernando Ordoñez Pérez (@dordonezpe)
 - Juan Sebastián Rodríguez León (@jrodriguezleo)
Fecha: 2026-12-08

## Estado

Aceptado

## Contexto

Con la incorporación del requerimiento funcional `REQ-03` y la historia de usuario `HU-003` (*Agendar en GCalendar*), los estudiantes de la Universidad Nacional de Colombia necesitan visualizar sus citas agendadas de **UNALSpace** en su **Google Calendar** personal o institucional con recordatorios automáticos, sin que una caída o latencia de Google afecte el agendamiento local en PostgreSQL 16+ ni exponga credenciales OAuth en texto plano.

Adicionalmente, las políticas de verificación de Google exigen solicitar el conjunto mínimo posible de permisos (*scopes*) sobre la cuenta del estudiante, y la universidad o el propio estudiante pueden restringir el uso de permisos OAuth externos, por lo que debe existir una vía alternativa funcional sin permisos sobre la cuenta.

## Decisión

Vamos a implementar la integración con Google Calendar como un **Vertical Slice** autónomo (`google-calendar-sync` en backend y `google-calendar` en frontend) bajo las siguientes decisiones técnicas:

1. **Sincronización unidireccional (`UNALSpace → Google Calendar`) con calendario secundario dedicado:** UNALSpace es la única fuente de verdad. Al conectar su cuenta, se crea un calendario secundario llamado `"UNAL-SPACE"` (`timeZone: "America/Bogota"`) utilizando el scope de mínimo privilegio `https://www.googleapis.com/auth/calendar.app.created` acompañado de `openid email` para mostrar la cuenta vinculada en la UI (`HU-003 CA #1`).
2. **Flujo OAuth 2.0 Authorization Code con PKCE (`S256`) y `state` firmado:** La autorización es incremental (solo se solicita cuando el estudiante pulsa *"Conectar Google Calendar"*), protegida contra interceptación mediante PKCE y contra CSRF mediante un token `state` firmado.
3. **Cifrado autenticado en reposo de Refresh Tokens (`[T04]` / `SCRUM-8`):** Nunca se almacenan *access tokens* en base de datos. El `refresh_token` se cifra en la capa de aplicación con **AES-256-GCM** (IV aleatorio de 96 bits, Auth Tag de 128 bits, contexto AAD por `usuario_id` y soporte de rotación mediante `clave_version`) antes de guardarse en `conexiones_google.refresh_token_cifrado` (`BYTEA`). Al desconectar la cuenta, el token se revoca ante Google y la columna vuelve a `NULL` (`ck_conexion_desconectada_sin_token`).
4. **Patrón Transactional Outbox en PostgreSQL 16+ e Idempotencia:** El trigger `trg_reservas_encolar_sync` registra la intención (`CREAR`, `ACTUALIZAR`, `ELIMINAR`) en `sincronizaciones_calendario` con un `google_event_id` determinista (UUID de la reserva sin guiones). Un Worker asíncrono en el backend procesa la cola fuera de la transacción con reintentos de espera exponencial ($30\text{ s} \times 2^{\text{intentos}}$) y control de concurrencia optimista (`version`), garantizando que una caída de Google jamás impida agendar en UNALSpace.
5. **Alternativa sin permisos OAuth (`HU-003 CA #6`):** Toda cita expone permanentemente la acción *"Agregar a mi calendario"* mediante enlace de plantilla precargado de Google Calendar (`action=TEMPLATE`) y descarga de archivo estándar `.ics` (RFC 5545 con alarma `-PT30M`).

## Alternativas consideradas

- **Scopes amplios (`auth/calendar` o `auth/calendar.events`):** Descartados porque otorgan lectura/escritura sobre todos los calendarios privados del estudiante, aumentando el riesgo de privacidad y la fricción de verificación ante Google.
- **Cuenta de servicio (*Service Account*) escribiendo en calendarios estudiantiles:** Descartada porque requiere delegación de dominio (*Domain-Wide Delegation*) otorgada por los administradores del Google Workspace central de la universidad y no funciona con cuentas `@gmail.com` personales.
- **Sincronización síncrona bloqueante dentro de la transacción de reserva:** Descartada porque acopla la disponibilidad de UNALSpace a la latencia o caídas de un proveedor externo.
- **Sincronización bidireccional (`events.watch` webhooks):** Descartada para este incremento porque exige endpoint público HTTPS permanente, renovación de canales y permisos más amplios sin ser necesaria cuando UNALSpace gobierna las reglas de negocio (`EXCLUDE USING gist`).

## Consecuencias

- **Positivas:**
  - Cumplimiento completo de los Criterios de Aceptación `CA #1` a `CA #6` y los 6 escenarios de manejo de errores de `HU-003`.
  - Cero exposición de credenciales en el cliente, en logs o en volcados de base de datos gracias a `TokenCipherService` (`AES-256-GCM`).
  - Idempotencia garantizada ante doble clic o reintentos de red gracias al `google_event_id` determinístico y al manejo de códigos `409`, `404` y `410`.
- **Negativas / Costos aceptados:**
  - Requiere configurar un proyecto en Google Cloud Console con credenciales OAuth 2.0 (*Web Application*) y usuarios de prueba registrados mientras la app se encuentre en modo *Testing*.

---

## Anexo Operativo (`[T01]` / `SCRUM-7`): Guía de Configuración en Google Cloud Console

1. Ingresar a [Google Cloud Console](https://console.cloud.google.com/) y crear un proyecto nuevo (ej. `unal-space-dev`).
2. Ir a **APIs & Services → Library**, buscar **Google Calendar API** y pulsar **Enable**.
3. Ir a **Google Auth Platform / OAuth consent screen**:
   - Seleccionar tipo **External** (modo *Testing* para cuentas `@unal.edu.co` y `@gmail.com` de prueba) o **Internal**.
   - Registrar nombre de aplicación `UNAL-SPACE` y agregar en **Data Access / Scopes**:
     - `https://www.googleapis.com/auth/calendar.app.created`
     - `openid`
     - `email`
   - En **Audience → Test users**, agregar los correos de los integrantes del equipo y del docente evaluador.
4. Ir a **Clients / Credentials → Create Credentials → OAuth client ID**:
   - Tipo de aplicación: **Web application**.
   - **Authorized JavaScript origins**: `http://localhost:5173` y `http://localhost:3001`.
   - **Authorized redirect URIs**: `http://localhost:3001/api/google-calendar/oauth/callback`.
5. Copiar `Client ID` y `Client Secret` dentro de `backend/.env` (a partir de `backend/.env.example`), y generar una clave de 256 bits para `TOKEN_ENCRYPTION_KEY`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
