import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppModule } from './app.module';

async function bootstrap() {
  // rawBody: true — requis pour la vérification de signature HMAC-SHA256
  // du webhook Didit (POST /api/v1/kyc/didit/webhook).
  const app = await NestFactory.create(AppModule, { rawBody: true });

  app.setGlobalPrefix('api/v1', { exclude: ['api/v1/health'] });

  // Healthcheck pour Railway / load-balancers
  const httpAdapter = app.getHttpAdapter();
  httpAdapter.get('/api/v1/health', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok' });
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.enableCors();

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  // no-console est desactive pour tout le backend (eslint.config.mjs).
  console.log(`Tontine backend démarré sur http://localhost:${port}/api/v1`);
}
bootstrap();
