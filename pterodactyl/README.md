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
| `DIRECT_URL` | subdominio sin Cloudflare para transferir más rápido (opcional) |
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

## Subdominio directo

Opcional. Los archivos suben y bajan por un segundo dominio que llega al
servidor sin pasar por Cloudflare. La web, las cuentas y las contraseñas siguen
en el dominio de siempre. Si el directo no responde, todo va por Cloudflare
como antes.

Hace falta una IP pública con los puertos **80 y 443** abiertos hacia la máquina
del nodo. Si tu operador usa CG-NAT no funcionará. Ten en cuenta que la IP del
servidor **queda a la vista** y sin la protección de Cloudflare.

En los ejemplos, `directo.karmancos.space` es el dominio nuevo.

1. **DNS.** En Cloudflare crea un registro `A` llamado `directo` con la IP
   pública del servidor y la nube en **gris** (*Solo DNS*). En naranja seguiría
   pasando por Cloudflare.

2. **Puertos.** Abre 80 y 443 (TCP, y 443 también en UDP para HTTP/3) en el
   router o firewall, hacia la máquina del nodo.

3. **Caddy** en la máquina del nodo, no dentro del contenedor. Consigue y
   renueva el certificado él solo. En `/etc/caddy/Caddyfile`:

   ```
   directo.karmancos.space {
       reverse_proxy IP:PUERTO
   }
   ```

   `IP:PUERTO` es la dirección asignada a KLoad en la pestaña *Network* del
   panel. Después, `sudo systemctl reload caddy`.

4. **Actívalo** en el `.env` de KLoad y reinicia el servidor:

   ```
   DIRECT_URL=https://directo.karmancos.space
   TRUST_PROXY=1
   ```

5. **Compruébalo** desde fuera de la red del servidor:

   ```
   curl -i https://directo.karmancos.space/api/ping
   ```

   Debe responder `204` con `access-control-allow-origin` y el dominio de la
   web. Si abres `https://directo.karmancos.space/` en el navegador, te lleva a
   la web normal.

Para quitarlo, vacía `DIRECT_URL` y reinicia.

Si usas otro proxy en vez de Caddy: tiene que conservar la cabecera `Host`,
añadir la IP real al final de `X-Forwarded-For` y atender **solo** ese dominio.
Si dejara pasar otros, se podrían falsear las IP y saltarse los límites de
intentos.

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
