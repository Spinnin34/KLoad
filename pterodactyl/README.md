# Desplegar KLoad en Pterodactyl

Panel de destino: `https://abyss.karmancos.space/server/12cfc9b8`

Hay dos caminos. El **A** es el rápido si ya tienes el servidor creado;
el **B** usa el egg para que todo quede configurable desde el panel.

---

## A · Subir el build a mano (5 minutos)

1. **Empaqueta** en tu PC:

   ```
   bun run pack
   ```

   Te deja `release/kload-deploy.zip` (unos pocos MB: solo el build, no hay
   código fuente ni `node_modules`).

2. **Súbelo** desde *File Manager* del servidor a `/home/container` y pulsa
   *Unzip*. Deberías quedarte con:

   ```
   /home/container
     ├── dist/
     ├── package.json
     ├── bun.lock
     ├── start.sh
     └── .env.example
   ```

3. **Crea el `.env`** en `/home/container` (copia `.env.example` y rellena).
   Lo mínimo imprescindible:

   ```
   PUBLIC_SITE_URL=https://tu-dominio
   MONGODB_URI=mongodb://usuario:clave@host:27017/kload?authSource=admin
   SESSION_SECRET=<64 caracteres hex al azar>
   CODE_PEPPER=<32 caracteres hex al azar>
   TRUST_PROXY=1
   ```

   > `PUBLIC_SITE_URL` es la URL pública real. Los enlaces que se comparten se
   > construyen con ella: si está mal, los enlaces apuntan a otro sitio.

4. **Instala las dependencias de runtime** desde la consola del panel:

   ```
   bun install --production
   ```

   Son solo dos: `mongodb` y `archiver`. Todo lo demás va ya compilado dentro
   de `dist/`.

5. **Comando de arranque** del servidor:

   ```
   bun ./dist/server/entry.mjs
   ```

   Si el egg que usas es de Node en vez de Bun:

   ```
   node ./dist/server/entry.mjs
   ```

6. **Arranca**. En la consola debe aparecer algo como
   `Server listening on http://0.0.0.0:<puerto>` y
   `[kload] janitor armed — every 60s`.

---

## B · Importar el egg

1. Panel → **Admin** → **Nests** → **Import Egg** → sube
   `pterodactyl/egg-kload.json`.
2. Crea el servidor con ese egg (imagen **Bun** recomendada).
3. Rellena las variables en la pestaña *Startup*. Están todas ahí: URI de
   Mongo, límites, horas de caducidad, SSO de karmancosid…
4. Si pones `DEPLOY_ZIP_URL` apuntando a un `kload-deploy.zip` accesible por
   HTTP, el instalador se lo descarga y lo descomprime solo. Si no, sube el
   zip a mano como en el camino A.

El egg expone estas variables, entre otras:

| Variable | Para qué sirve |
|---|---|
| `PUBLIC_SITE_URL` | URL pública; con ella se construyen los enlaces |
| `MONGODB_URI` | cadena de conexión completa |
| `ANON_MAX_UPLOAD_BYTES` | tope sin cuenta (por defecto 100 MB) |
| `USER_MAX_UPLOAD_BYTES` | tope con cuenta — `0` es ilimitado |
| `DISK_BUDGET_BYTES` | presupuesto de disco; al pasarse, el janitor va echando lo que antes caduque |
| `MIN/MAX/DEFAULT_TTL_HOURS` | rango del deslizador de caducidad |
| `CLEANUP_INTERVAL_SECONDS` | cada cuánto barre el janitor |
| `TRUST_PROXY` | ponlo a `1` si hay nginx o Cloudflare delante |
| `AUTH_*` | SSO de karmancosid (opcional) |

---

## MongoDB

KLoad guarda en Mongo **solo los metadatos** (nombre, tamaño, código,
caducidad, hash de la contraseña). Los archivos van al disco del contenedor,
en `STORAGE_DIR`. Así Mongo se mantiene diminuta aunque muevas terabytes.

Si Mongo corre en otro servidor del mismo panel, usa la IP interna y el
puerto asignado, no `127.0.0.1`.

Para crear los índices desde tu PC apuntando a esa base:

```
bun run db:setup
```

Y para ver qué hay guardado:

```
bun run db:stats
```

Si no los ejecutas no pasa nada: la app crea sus índices sola la primera vez
que atiende una petición.

---

## Detrás de un proxy

Si hay nginx delante, sube el límite de cuerpo o los fragmentos grandes se
cortarán:

```nginx
location / {
    proxy_pass http://127.0.0.1:PUERTO;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    client_max_body_size 0;      # los fragmentos ya van limitados por la app
    proxy_request_buffering off; # deja que el cuerpo fluya a disco
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
```

`proxy_request_buffering off` es el ajuste importante: sin él nginx guarda
cada fragmento entero en disco antes de pasárselo a la app, y se pierde la
ventaja de ir escribiendo al vuelo.

En Cloudflare, ojo: el plan gratuito corta las subidas en 100 MB por
petición. Los fragmentos de KLoad son de 8 MB, así que pasa sin problema.

---

## Espacio en disco

El janitor corre dentro del propio proceso cada `CLEANUP_INTERVAL_SECONDS` y
hace cuatro cosas:

1. borra los paquetes caducados (archivos **y** registro);
2. borra las subidas abandonadas a medias;
3. borra directorios huérfanos que quedaron en disco sin registro en Mongo;
4. si `DISK_BUDGET_BYTES` está puesto, va echando lo que antes caduque hasta
   volver por debajo del presupuesto.

Con eso el disco no crece sin control aunque nadie lo vigile.
