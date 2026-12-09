# [T10 / SCRUM-15] Demo de HU-003 con cuentas de prueba

Guion para mostrar la sincronización con Google Calendar (REQ-03 / HU-003) usando cuentas de
prueba, sin exponer datos reales ni secretos. Cubre los 6 criterios de aceptación y 3 casos de
error de HU-003.

> **Estado:** la integración con la API real de Google solo se ha probado con mocks
> (`google-calendar.test.ts`). Este guion **es** la prueba con credenciales reales: hay que
> ensayarlo completo al menos una vez antes de la sustentación.

## 1. Cuentas que se usan

### 1.1 Cuentas de la aplicación (ya están en `database/04_seed_data.sql`)

Inicio de sesión local con `POST /api/auth/session` (solo correo `@unal.edu.co`, sin contraseña).

| Rol en la demo | Nombre | Correo institucional (ficticio) |
|---|---|---|
| Estudiante A: conecta Google | Camila Andrea Rodríguez Muñoz | `carodriguezm@unal.edu.co` |
| Estudiante B: **no** conecta Google (CA #6) | Santiago Gómez Patiño | `sgomezp@unal.edu.co` |
| Reserva | Valentina López Herrera | `vlopezh@unal.edu.co` |

### 1.2 Cuenta de Google de prueba

- Crear **una cuenta de Gmail dedicada** a la demo (p. ej. `unalspace.demo.<equipo>@gmail.com`).
  No usar la cuenta personal ni la institucional de nadie: durante la demo se ven su correo y su calendario.
- Registrar esa cuenta en Google Cloud → *Google Auth Platform* → *Audiencia* → **Usuarios de prueba**.
  Mientras la app esté en modo *Testing*, Google rechaza el consentimiento de cualquier cuenta que no esté en esa lista.
- Las credenciales (contraseña y 2FA) se comparten por un canal privado, **nunca** en Jira, en el repo ni en capturas.

> Según la documentación de Google, en modo *Testing* los *refresh tokens* pueden caducar a los 7 días.
> Hay que conectar la cuenta **el mismo día** de la demo, no antes.

## 2. Preparación (día de la demo, ~30 min antes)

1. `git pull` de la rama integrada (HU-003 + T03, T04, T05 y T07).
2. `backend/.env` a partir de `backend/.env.example`, con:
   - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` del cliente `unal-space-web-dev` (canal privado).
   - `TOKEN_ENCRYPTION_KEY` **nueva**, generada con
     `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
     No usar el valor de ejemplo ni la clave de respaldo del código.
   - `JWT_SECRET` propio (no el de ejemplo).
   - `GOOGLE_REDIRECT_URI` igual, carácter por carácter, al URI autorizado en Google Cloud.
3. `docker compose up -d`, después backend (`npm run dev` en `backend/`) y frontend (`npm run dev` en `frontend/`).
4. Comprobar `npm test` en `backend/` (debe pasar todo, incluido `google-api-responses.test.ts`).
5. Navegador en **ventana privada**, con sesión iniciada solo en la cuenta de Google de prueba.
6. Abrir Google Calendar de la cuenta de prueba en otra pestaña, en la vista *Semana*.

## 3. Guion

| # | Paso | Resultado esperado | HU-003 |
|---|---|---|---|
| 1 | Entrar como Estudiante A y abrir el panel de Google Calendar | Estado "No conectado" y descripción de permisos | CA #1 |
| 2 | Pulsar "Conectar" → aceptar el consentimiento con la cuenta de prueba | Estado "Conectado", correo visible; en Google aparece el calendario **UNAL-SPACE** | CA #1 |
| 3 | Reservar un espacio para la próxima semana hábil | La cita pasa a "Sincronizada"; el evento aparece en UNAL-SPACE con recordatorio | CA #2 |
| 4 | Reprogramar la cita a otra hora | El **mismo** evento se mueve (no se duplica) | CA #3 |
| 5 | Borrar el evento a mano en Google y reprogramar otra vez | El evento se vuelve a crear sin error | Error #5 |
| 6 | Cancelar la cita | El evento desaparece de Google | CA #4 |
| 7 | Desconectar la cuenta | Estado "No conectado"; las citas siguen en UNAL-SPACE | CA #5 |
| 8 | Entrar como Estudiante B, reservar y usar "Agregar a mi calendario" / descargar `.ics` | Se abre la plantilla de Google o se descarga el `.ics` sin conectar cuenta | CA #6 |
| 9 | Conectar de nuevo y, en el consentimiento, pulsar **Cancelar** | Mensaje "No se conectó tu Google Calendar porque no autorizaste el acceso…" | Error #1 |
| 10 | Con la cuenta conectada, quitar el acceso desde myaccount.google.com → Seguridad → Apps de terceros, y reservar | Estado "Reconexión requerida" | Error #2 |

Opcional (Error #3): desconectar la red del backend al reservar y mostrar el *toast* de error de conexión y el reintento.

## 4. Plan B

- Si falla el consentimiento de Google (cuenta no registrada como usuario de prueba, `redirect_uri_mismatch`):
  saltar a los pasos 8 (`.ics`, no depende de OAuth) y mostrar las pruebas automatizadas con `npm test`.
- Tener grabado un video del ensayo completo por si no hay red en la sala.

## 5. Qué reportar en SCRUM-15 después del ensayo

- Resultado de cada paso (Cumple / No cumple) y, si falla, qué se vio. **Sin** tokens, secretos ni capturas del `.env`.
- Fecha, sistema operativo y navegador.
- Al terminar: quitar el acceso de la app en la cuenta de prueba y rotar el *client secret* si se mostró en pantalla por error.
