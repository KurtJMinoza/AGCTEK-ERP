const path = require('path')

const root = __dirname
const tile38Dir = path.join(root, 'tools', 'tile38', 'tile38-1.38.0-windows-amd64')
const tile38Data = path.join(root, 'tools', 'tile38', 'data')
const storefrontDir = path.join(root, 'apps', 'storefront')
const expoCli = path.join(storefrontDir, 'node_modules', 'expo', 'bin', 'cli')
// const nginxDir = path.join(root, 'tools', 'nginx', 'nginx-1.28.0') // Traccar path paused

module.exports = {
    apps: [
        // Cloudflare tunnel → :3010. Next cannot proxy Socket.IO; edge proxy does.
        {
            name: 'erp-edge',
            cwd: root,
            script: path.join(root, 'scripts', 'erp-edge-proxy.cjs'),
            interpreter: 'node',
            env: {
                NODE_ENV: 'production',
                EDGE_PORT: '3010',
                API_INTERNAL_URL: 'http://127.0.0.1:3011',
                NEXT_INTERNAL_URL: 'http://127.0.0.1:3020',
            },
        },
        {
            name: 'erp-frontend',
            cwd: root,
            script: path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next'),
            // Listen on loopback only — LAN/public traffic enters via erp-edge :3010.
            // Binding 0.0.0.0 made Auth.js emit broken https://0.0.0.0:3020 URLs.
            args: 'start -H 127.0.0.1 -p 3020',
            interpreter: 'node',
            env: {
                NODE_ENV: 'production',
                API_INTERNAL_URL: 'http://127.0.0.1:3011',
                AUTH_TRUST_HOST: 'true',
                // Canonical public origin for this machine (edge proxy :3010).
                // Without this, Auth.js may redirect to the internal Next :3020 host.
                AUTH_URL: 'https://erp.agctek.co',
                // Keep session cookies readable in RSC (see src/auth.ts).
                AUTH_SECURE_COOKIES: 'false',
            },
        },
        {
            name: 'erp-backend',
            cwd: path.join(root, 'backend'),
            script: path.join(root, 'backend', 'dist', 'main.js'),
            interpreter: 'node',
            env: {
                NODE_ENV: 'production',
            },
        },
        // Storefront (SDK 57, Metro). Both processes read apps/storefront/.env for
        // EXPO_PUBLIC_* — keep URLs there, not duplicated in this file.
        {
            // Expo Go / Metro dev server: LAN bind so phones can load the QR bundle.
            name: 'storefront',
            cwd: storefrontDir,
            script: expoCli,
            args: 'start --go --lan --port 8082',
            interpreter: 'node',
            env: {
                NODE_ENV: 'development',
                EXPO_NO_TELEMETRY: '1',
            },
        },
        {
            // Expo web dev server: loopback only, separate port from Metro/Go.
            name: 'storefront-web',
            cwd: storefrontDir,
            script: expoCli,
            args: 'start --web --localhost --port 8083',
            interpreter: 'node',
            env: {
                NODE_ENV: 'development',
                EXPO_NO_TELEMETRY: '1',
            },
        },
        {
            name: 'tile38',
            cwd: tile38Dir,
            script: path.join(tile38Dir, 'tile38-server.exe'),
            args: `-d "${tile38Data}" -h 127.0.0.1 -p 9851`,
            interpreter: 'none',
        },
        // Traccar path paused — use flespi MQTT (docs/SCM_FLESPI_VL502.md).
        // Re-enable nginx-telematics only when reviving docs/SCM_NGINX_TRACCAR.md.
        // {
        //     name: 'nginx-telematics',
        //     cwd: nginxDir,
        //     script: path.join(nginxDir, 'nginx.exe'),
        //     interpreter: 'none',
        //     kill_timeout: 5000,
        // },
    ],
}
