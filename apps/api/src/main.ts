import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { CONFIG_TOKEN } from './modules/config/config.module.js';
import { NestPinoLoggerAdapter } from '@attendance/logging';
import { RequestLoggingInterceptor } from './common/interceptors/logging.interceptor.js';
import { GlobalHttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { type AppConfig } from '@attendance/config';
import { registerHikvisionPushParsers } from './common/hikvision-push-body.js';
import { registerZktecoAdmsParsers } from './common/zkteco-adms-body.js';
import { verifyAndStripProxyContext } from './common/proxy-context.js';

async function bootstrap(): Promise<void> {
  const fastifyAdapter = new FastifyAdapter({
    logger: false, // Internal logger disabled in favor of our Pino logger
    // Raise the default 1 MB body limit so bulk employee-mapping imports
    // (thousands of JSON rows) are not rejected as "Request body is too large".
    bodyLimit: 25 * 1024 * 1024, // 25 MB
  });

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, fastifyAdapter, {
    bufferLogs: true,
  });

  // Real Hikvision terminals push multipart/form-data (JSON part + pictures) or
  // XML; without these parsers Fastify rejects their pushes with 415.
  registerHikvisionPushParsers(app.getHttpAdapter().getInstance() as never);
  // ZKTeco ADMS terminals upload plain text under their own content types.
  registerZktecoAdmsParsers(app.getHttpAdapter().getInstance() as never);

  const config = app.get<AppConfig>(CONFIG_TOKEN);

  // Trust boundary: only the dashboard proxy may tell us the workspace and the
  // browser's IP, and only with a valid signature. Runs before routing, guards
  // and logging, so nothing downstream ever sees an unverified claim.
  (app.getHttpAdapter().getInstance() as unknown as {
    addHook: (name: 'onRequest', fn: (req: { headers: Record<string, string | string[] | undefined> }, _reply: unknown, done: () => void) => void) => void;
  }).addHook('onRequest', (req, _reply, done) => {
    verifyAndStripProxyContext(req.headers, config.PROXY_SHARED_SECRET);
    done();
  });

  const loggerAdapter = app.get(NestPinoLoggerAdapter);
  app.useLogger(loggerAdapter);

  // Enable graceful shutdown hooks
  app.enableShutdownHooks();

  // Security headers with Helmet
  await app.register(helmet as never, {
    contentSecurityPolicy: config.NODE_ENV === 'production',
  });

  // CORS support
  await app.register(cors as never, {
    origin: config.CORS_ORIGIN,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  // Global interceptors & filters
  app.useGlobalInterceptors(new RequestLoggingInterceptor());
  app.useGlobalFilters(new GlobalHttpExceptionFilter());

  // Swagger / OpenAPI documentation
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Enterprise Attendance Integration Platform API')
    .setDescription('Central Control Plane, Device Registry, and Attendance Distribution API')
    .setVersion(config.SERVICE_VERSION)
    .addTag('Health & Telemetry', 'Liveness, readiness, and infrastructure health')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document);

  await app.listen(config.PORT, config.HOST);
  loggerAdapter.log(
    `🚀 Attendance API server running on http://${config.HOST}:${config.PORT} (env: ${config.NODE_ENV})`,
    'Bootstrap',
  );
  loggerAdapter.log(
    `📖 API Documentation available at http://${config.HOST}:${config.PORT}/docs`,
    'Bootstrap',
  );
}

bootstrap().catch((error) => {
  console.error('Fatal error during API bootstrap:', error);
  process.exit(1);
});
