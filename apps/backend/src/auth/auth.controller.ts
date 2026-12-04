import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthThrottlerGuard } from '../common/guards/auth-throttler.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtPayload } from './strategies/jwt.strategy';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { CreatePinDto } from './dto/create-pin.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';

const MINUTE = 60_000;

@UseGuards(AuthThrottlerGuard)
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @UseGuards(JwtAuthGuard)
  @Post('register')
  register(@CurrentUser() user: JwtPayload, @Body() dto: RegisterDto) {
    return this.authService.register(user.sub, dto);
  }

  // Chaque requête déclenche un SMS payant.
  @Throttle({ default: { limit: 3, ttl: 10 * MINUTE, blockDuration: 10 * MINUTE } })
  @Post('otp/request')
  requestOtp(@Body() dto: RequestOtpDto) {
    return this.authService.requestOtp(dto);
  }

  @Throttle({ default: { limit: 10, ttl: 15 * MINUTE, blockDuration: 15 * MINUTE } })
  @Post('otp/verify')
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.authService.verifyOtp(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('pin/create')
  createPin(@CurrentUser() user: JwtPayload, @Body() dto: CreatePinDto) {
    return this.authService.createPin(user.sub, dto);
  }

  @Throttle({ default: { limit: 5, ttl: 15 * MINUTE, blockDuration: 15 * MINUTE } })
  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  // Renouvellement silencieux des jetons pendant l'utilisation (point 7.4).
  @Throttle({ default: { limit: 30, ttl: 15 * MINUTE } })
  @Post('refresh')
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto.refreshToken);
  }
}
