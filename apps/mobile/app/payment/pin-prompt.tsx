import React from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';

/**
 * Ancien écran 32 (code PIN opérateur, paiement in-app CinetPay). Depuis
 * le point 7.6, les membres paient directement le caissier puis déclarent
 * leur paiement : la route est conservée pour les liens existants et
 * redirige vers payment/declare.
 */
export default function PaymentPinPromptRedirect() {
  const { groupId, eventId, amount } = useLocalSearchParams<{
    groupId?: string;
    eventId?: string;
    amount?: string;
  }>();
  return (
    <Redirect
      href={{
        pathname: '/payment/declare',
        params: {
          kind: eventId ? 'event' : 'contribution',
          ...(groupId ? { groupId } : {}),
          ...(eventId ? { eventId } : {}),
          ...(amount ? { amount } : {}),
        },
      }}
    />
  );
}
