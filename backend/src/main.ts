import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadEnvFile } from 'node:process'
import { NestFactory } from '@nestjs/core'
import { ValidationPipe } from '@nestjs/common'
import { IoAdapter } from '@nestjs/platform-socket.io'
import {
    FastifyAdapter,
    NestFastifyApplication,
} from '@nestjs/platform-fastify'
import multipart from '@fastify/multipart'
import { AppModule } from './app.module'

/**
 * PM2 starts the API from its compiled entry point and does not load backend/.env
 * automatically. Load it before AppModule initializes Prisma and other services.
 * Existing process environment variables remain authoritative.
 */
const backendEnvPath = join(__dirname, '..', '.env')
if (existsSync(backendEnvPath)) loadEnvFile(backendEnvPath)

async function bootstrap() {
    const app = await NestFactory.create<NestFastifyApplication>(
        AppModule,
        new FastifyAdapter({
            bodyLimit: 15 * 1024 * 1024,
            // Signed tokens travel as path params (e.g. /public/tracking/:token); default is 100.
            maxParamLength: 1024,
        }),
    )

    // Register before global prefix so multipart parser is available on all routes.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (app as any).register(multipart, {
        limits: {
            fileSize: 10 * 1024 * 1024,
        },
    })

    app.setGlobalPrefix('api/v1')

    app.useGlobalPipes(
        new ValidationPipe({
            whitelist: true,
            transform: true,
            transformOptions: { enableImplicitConversion: true },
        }),
    )

    // Attach Socket.IO to Fastify's underlying Node HTTP server.
    app.useWebSocketAdapter(new IoAdapter(app.getHttpServer()))

    app.enableCors({
        origin: true,
        credentials: true,
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    })

    const port = Number(process.env.PORT) || 3011
    await app.listen({ port, host: '0.0.0.0' })

    console.log(`AGCTEK ERP API running on http://localhost:${port}`)
}

bootstrap()
