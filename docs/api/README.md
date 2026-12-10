# Documentación de interfaz · Entrega 2

[`openapi.yaml`](openapi.yaml) describe los endpoints del flujo que se defiende (REQ-03 / HU-003): método, ruta, entradas con tipos y campos obligatorios, autenticación y ejemplos de éxito y de rechazo.

Para verlo con formato, abre <https://editor.swagger.io> y pega el contenido del archivo, o usa la extensión OpenAPI de tu editor.

| Paso del flujo | Endpoint |
| --- | --- |
| Iniciar sesión | `POST /api/auth/session` |
| Ver si la cuenta está conectada | `GET /api/google-calendar/status` |
| Conectar Google (Escenario 1) | `POST /api/google-calendar/oauth/authorize` y regreso por `GET /api/google-calendar/oauth/callback` |
| **Rechazo: permiso denegado (Escenario 7)** | `GET /api/google-calendar/oauth/callback?error=access_denied` → 302 a `?googleCalendar=denied` |
| **Agendar una cita (Escenario 2)** | `POST /api/availability/reservations` |
| Ver el estado de sincronización | `GET /api/google-calendar/reservations` |
| Reintentar una cita | `POST /api/google-calendar/reservations/{reservaId}/retry` |

Este archivo parte del contrato de interfaz de la Entrega 1 (`docs/design/02_Interaction_and_Data_Design.md`, §3): misma autenticación institucional y misma forma de error `{ success, errorCode, message }`. Los endpoints de Google Calendar son nuevos de este incremento.

El archivo no contiene contraseñas, tokens ni secretos.
