# Configuración de Google Cloud (SCRUM-7)

Capturas del proyecto `unal-space-dev` en Google Cloud, tomadas el 9 de diciembre de 2026. No incluyen el client secret ni los correos de los usuarios de prueba.

| Captura | Qué muestra |
| --- | --- |
| [01-calendar-api-habilitada.png](01-calendar-api-habilitada.png) | Google Calendar API habilitada en el proyecto |
| [02-publico-modo-prueba-externo.png](02-publico-modo-prueba-externo.png) | App en modo **Prueba**, usuarios externos, 5 usuarios de prueba (los 4 integrantes y `unalspace@gmail.com`) |
| [03-permisos-calendar-app-created.png](03-permisos-calendar-app-created.png) | Único permiso registrado: `calendar.app.created`, que solo deja manejar el calendario "UNAL-SPACE" que crea la app |
| [04-cliente-oauth-uris.png](04-cliente-oauth-uris.png) | Cliente `unal-space-web-dev` con el origen `http://localhost:5173` y el URI de redirección `http://localhost:3001/api/google-calendar/oauth/callback` |

## Cómo usarlo en tu máquina

1. Pide el client secret por interno. Nunca lo pegues en Jira, en el repo ni en capturas.
2. En `backend/.env` pon `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`.
3. Para conectar Google Calendar tienes que entrar con una de las cuentas registradas como usuario de prueba.

Si Google responde `redirect_uri_mismatch`, revisa que `GOOGLE_REDIRECT_URI` en tu `.env` sea exactamente `http://localhost:3001/api/google-calendar/oauth/callback`.
