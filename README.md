# KLoad

Sube un archivo o una carpeta entera, dile cuántas horas quieres que viva
(1–24) y comparte el enlace o las **6 letras** del código. Pasado el plazo
desaparece del disco y de la base de datos.

```
Astro 5 (SSR, adaptador Node)  ·  Bun  ·  MongoDB (solo metadatos)  ·  blobs en disco
```

---

## Qué hace

- **Subida por fragmentos en paralelo.** El archivo se corta en trozos que se
  escriben directamente en su posición final del disco, entre 6 y 16 a la vez.
  Nada se guarda en memoria, así que una carpeta de 20 GB va igual de
  cómoda que una foto de 2 MB.
- **Aguanta cortes breves.** Cada fragmento se reintenta durante un minuto. Si se
  cierra la pestaña, la subida empieza de nuevo.
- **Carpetas de verdad.** Arrástralas con toda su estructura; se descargan
  como zip con las subcarpetas intactas, o archivo a archivo.
- **Caducidad de 1 a 24 horas**, con deslizador.
- **Contraseña** (scrypt) y/o **código de 6 letras** obligatorio, para que el
  enlace por sí solo no sirva.
- **Límite de descargas** opcional: se autodestruye al llegar al número.
- **Limpieza automática** cada minuto: caducados, subidas a medias,
  directorios huérfanos y presupuesto de disco.
- **100 MB sin cuenta, ilimitado entrando con karmancosid** (configurable).
- Descargas con soporte de `Range`, así que se reanudan y el vídeo busca. La
  página baja los archivos sueltos por 8 conexiones a la vez; los zip, por una.

## Diseño

Dos colores planos, `#070707` y `#ff1f1f`, y una sola pantalla sin scroll. Lo
rojo sobre rojo se vuelve negro con `mix-blend-mode: difference`. Tipografía:
Archivo variable.

- **El disco** (`dial.ts`) es el botón de subir y el reloj con el que se eligen
  las horas; el aro de marcas solo aparece en ese paso.
- **El agua** (`scene.ts`) es una superficie de muelles: las gotas y el ratón
  dejan ondas reales. Al subir crece desde abajo; al descargar cae desde arriba.
- **La descarga**: una gota cae cada segundo sobre la cuenta atrás y el agua va
  tapando el reloj a medida que se acaba el plazo.
- **El progreso** cuenta de 1 a 100 con bytes reales. Las descargas de más de
  1,5 GB (300 MB en móvil) van por el gestor del navegador, sin animación, para
  no llenar la memoria.

Unos 20 KB de JavaScript (gzip) en total. La única librería de cliente es `uqr`.

---

## Puesta en marcha

```bash
bun install
cp .env.example .env     # y rellena MONGODB_URI
bun run db:setup         # opcional: crea los índices por adelantado
bun run dev
```

En `http://localhost:4321`.

### Producción

```bash
bun run build
bun ./dist/server/entry.mjs
```

### Empaquetar para el panel

```bash
bun run pack             # deja release/kload-deploy.zip
```

Los pasos completos para Pterodactyl están en
[`pterodactyl/README.md`](pterodactyl/README.md), junto con un egg
importable en [`pterodactyl/egg-kload.json`](pterodactyl/egg-kload.json).

---

## Configuración

Todo sale de variables de entorno (nunca de `import.meta.env`), así que el
mismo `dist/` sirve en cualquier sitio. Ver [`.env.example`](.env.example).

Las que más importan:

| Variable | Por defecto | Qué hace |
|---|---|---|
| `PUBLIC_SITE_URL` | `http://localhost:4321` | URL pública con la que se construyen los enlaces |
| `DIRECT_URL` | — | dirección sin Cloudflare para mover archivos más rápido ([cómo montarla](pterodactyl/README.md#subdominio-directo)) |
| `MONGODB_URI` | — | cadena de conexión |
| `STORAGE_DIR` | `./data/blobs` | dónde viven los archivos |
| `ANON_MAX_UPLOAD_BYTES` | `104857600` | tope sin cuenta (100 MB) |
| `USER_MAX_UPLOAD_BYTES` | `0` | tope con cuenta; `0` = sin límite |
| `MIN/MAX/DEFAULT_TTL_HOURS` | `1` / `24` / `6` | rango de caducidad |
| `CLEANUP_INTERVAL_SECONDS` | `60` | cada cuánto barre el janitor |
| `DISK_BUDGET_BYTES` | `0` | presupuesto de disco; `0` = sin tope |
| `CHUNK_SIZE` | `8388608` | tamaño base de fragmento (8 MiB) |
| `TRUST_PROXY` | `0` | ponlo a `1` detrás de nginx/Cloudflare |

### karmancosid (SSO)

Cliente confidencial OIDC con PKCE S256 y verificación de firma RS256. Mientras
`AUTH_ENABLED=0` la web funciona entera en modo anónimo con el tope de
100 MB para todos.

```
AUTH_ENABLED=1
AUTH_ISSUER=https://id.karmancos.space
AUTH_CLIENT_ID=…
AUTH_CLIENT_SECRET=…
```

Usa los permisos `openid profile` y un SESSION_SECRET aleatorio de al menos 32 caracteres. El acceso comienza en `/api/auth/login`.

La URL de retorno que hay que dar de alta en karmancosid es
`<PUBLIC_SITE_URL>/api/auth/callback`.

---

## Cómo está montado

```
src/
  lib/
    env.ts        configuración, leída de process.env
    db.ts         cliente de Mongo e índices
    models.ts     tipos de los documentos
    storage.ts    disco: rutas seguras, escritura por offset, zip al vuelo
    crypto.ts     scrypt, HMAC, cookies firmadas
    ids.ts        slugs y códigos de 6 letras
    bundles.ts    búsqueda y control de acceso
    serve.ts      descargas con Range y zip
    direct.ts     el subdominio directo: qué sirve, CORS y pases de descarga
    backpressure.ts  envía al ritmo de quien descarga, sin llenar la memoria
    cleanup.ts    el janitor
    oidc.ts       karmancosid
    session.ts    sesión y permisos por paquete
  pages/
    index.astro          la pantalla única: subir, horas, progreso, código
    d/[slug].astro       página de descarga (con su muro si está protegida)
    mis-subidas.astro    lo que tienes vivo (con sesión)
    dl/[slug].ts         descarga directa / zip
    dl/[slug]/f/[id].ts  un archivo suelto del paquete
    api/…                upload, resolve, unlock, auth, stats
  scripts/
    dial.ts         el disco: física y reloj, en canvas
    scene.ts        el agua: olas, gotas y hojas, en canvas
    home.ts         la pantalla única
    transfer.ts     motor de subida por fragmentos
    download.ts     página de descarga
    parts.ts        descarga en varias partes a la vez
    route.ts        comprueba si el subdominio directo responde
    ui.ts           avisos y copiar
```

### Dos detalles que no son obvios

**Por qué hay un registro de fragmentos.** Los archivos se pre-alojan con su
tamaño final para poder escribir los trozos en paralelo en su offset, lo que
significa que el tamaño en disco no dice nada sobre cuántos bytes han
llegado de verdad. Por eso cada fragmento aceptado apunta su índice en la
sesión de subida, y `finish` solo publica el paquete cuando están todos.

**Por qué los zip no se comprimen.** Son transferencias de minutos, y casi
todo lo que se comparte (vídeo, imágenes, zips) ya viene comprimido.
Comprimir otra vez gastaría CPU para ahorrar casi nada, así que se empaqueta
en modo *store* y el zip empieza a salir al instante.

---

## Seguridad

- Contraseñas con scrypt (N=16384) y comparación en tiempo constante.
- Cookies de sesión y de permiso firmadas con HMAC-SHA256 y con caducidad.
- Las rutas de los archivos se sanean: nada de `..`, rutas absolutas, letras
  de unidad ni nombres reservados de Windows.
- Los códigos se resuelven con límite de intentos (12 por minuto e IP), lo
  que hace inviable probar los 191 millones de combinaciones.
- Las IP solo se guardan como huella HMAC truncada, para limitar abusos.
- Un paquete bloqueado no filtra ni el nombre del archivo hasta que se abre.
- `nosniff`, `X-Frame-Options: DENY` y descargas siempre como
  `application/octet-stream` salvo en una lista corta de tipos seguros.

### Despliegue de producción

KLoad utiliza [GitHub Auto Deploy con Bun](https://github.com/Spinnin34/ptero-bun-deploy)
con la rama main y el comando de inicio `bash scripts/ptero.sh`.
La aplicación consulta la rama cada 90 segundos. Cuando cambia, espera a que
GitHub Actions valide esa revisión, la descarga y recompila. Hay una breve
interrupción durante la compilación. Un reinicio manual del Egg descarga la
última revisión directamente. Este modo usa el repositorio público sin
guardar claves de Pterodactyl en Actions.

El archivo privado /home/container/.env configura el dominio y MongoDB.
Las subidas y temporales se guardan en /home/container/data, fuera del checkout.
