import { Matches } from 'class-validator';
import { EXPO_PUSH_TOKEN_PATTERN } from '../expo-push.client';

export class RegisterPushTokenDto {
  @Matches(EXPO_PUSH_TOKEN_PATTERN, { message: 'Jeton Expo Push invalide.' })
  token!: string;
}
