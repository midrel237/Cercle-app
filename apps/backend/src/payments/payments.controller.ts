import { Body, Controller, Get, Headers, HttpCode, Logger, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtPayload } from '../auth/strategies/jwt.strategy';
import { PaymentsService } from './payments.service';
import { AddPaymentMethodDto } from './dto/add-payment-method.dto';
import { InitiatePaymentDto } from './dto/initiate-payment.dto';
import { PrepareContributionDto } from './dto/prepare-contribution.dto';
import { DecidePaymentDto } from './dto/decide-payment.dto';
import { PaymentConfirmationService } from './payment-confirmation.service';
import { CashierService } from '../groups/cashier.service';
import { assertActiveMember } from '../common/membership';
import { PrismaService } from '../database/prisma.service';

@Controller('payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly confirmation: PaymentConfirmationService,
    private readonly cashier: CashierService,
    private readonly prisma: PrismaService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Post('prepare')
  async prepare(@CurrentUser() user: JwtPayload, @Body() dto: PrepareContributionDto) {
    // Point 7.6 : appelé quand le membre DÉCLARE avoir payé le caissier.
    const transaction = await this.paymentsService.prepareContribution(user.sub, dto);
    await this.confirmation.notifyDeclared(transaction);
    return transaction;
  }

  // Compte de dépôt du caissier, sur lequel les membres paient.
  @UseGuards(JwtAuthGuard)
  @Get('group/:groupId/cashier-account')
  async cashierAccount(@CurrentUser() user: JwtPayload, @Param('groupId') groupId: string) {
    await assertActiveMember(this.prisma, groupId, user.sub);
    return this.cashier.account(groupId);
  }

  // Paiements déclarés / versements à faire, en attente du caissier.
  @UseGuards(JwtAuthGuard)
  @Get('group/:groupId/pending')
  listPending(@CurrentUser() user: JwtPayload, @Param('groupId') groupId: string) {
    return this.confirmation.listPending(groupId, user.sub);
  }

  // Le caissier confirme (ou rejette) un paiement déclaré.
  @UseGuards(JwtAuthGuard)
  @Post('group/:groupId/pending/:transactionId/decision')
  decide(
    @CurrentUser() user: JwtPayload,
    @Param('groupId') groupId: string,
    @Param('transactionId') transactionId: string,
    @Body() dto: DecidePaymentDto,
  ) {
    return this.confirmation.decide(groupId, transactionId, user.sub, dto.done);
  }

  @UseGuards(JwtAuthGuard)
  @Post('initiate')
  initiate(@CurrentUser() user: JwtPayload, @Body() dto: InitiatePaymentDto) {
    return this.paymentsService.initiate(user.phoneNumber, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('methods')
  listMethods(@CurrentUser() user: JwtPayload) {
    return this.paymentsService.listPaymentMethods(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Post('methods')
  addMethod(@CurrentUser() user: JwtPayload, @Body() dto: AddPaymentMethodDto) {
    return this.paymentsService.addPaymentMethod(user.sub, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('methods/:id')
  findOneMethod(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.paymentsService.listPaymentMethods(user.sub).then((methods) =>
      methods.find((m) => m.id === id),
    );
  }

  /**
   * Webhook CinetPay (public : authentifié par HMAC, pas par JWT).
   * La signature se calcule sur le CORPS BRUT (rawBody: true dans main.ts)
   * avec l'en-tête `x-token`. Format CinetPay :
   * { transaction_id, payment_token, status: 'ACCEPTED' | 'REFUSED', … }
   * On renvoie 200 à CinetPay même sans transaction connue (idempotence).
   */
  @Post('webhook')
  @HttpCode(200)
  async webhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-token') token: string,
    @Body() payload: {
      transaction_id: string;
      payment_token: string;
      status: string;
    },
  ) {
    const raw = req.rawBody?.toString('utf8') ?? JSON.stringify(payload);
    const confirmed = payload.status === 'ACCEPTED';
    try {
      return await this.paymentsService.handleWebhook(raw, token, {
        transactionId: payload.transaction_id,
        externalReference: payload.payment_token,
        status: confirmed ? 'confirmed' : 'failed',
      });
    } catch (err) {
      // CinetPay exige un acquittement 200 même en cas d'échec : le log est
      // le seul signal d'une signature invalide (tentative d'usurpation).
      this.logger.warn(
        `Webhook CinetPay rejeté (transaction ${payload.transaction_id}) : ${(err as Error).message}`,
      );
      return { received: true };
    }
  }
}
