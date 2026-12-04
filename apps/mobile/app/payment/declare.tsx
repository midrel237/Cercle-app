import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppButton } from '../../src/components/AppButton';
import { groupsApi } from '../../src/services/endpoints/groups';
import { loansApi } from '../../src/services/endpoints/loans';
import { paymentsApi, type CashierAccountDto } from '../../src/services/endpoints/payments';
import { colors, fonts, radii, spacing } from '../../src/theme';

const PROVIDER_LABEL: Record<string, string> = {
  MTN_MOMO: 'MTN MoMo',
  ORANGE_MONEY: 'Orange Money',
};

type Kind = 'contribution' | 'event' | 'loan';

/**
 * Payer le caissier puis déclarer le paiement (point 7.6, Option A :
 * Cercle ne détient jamais les fonds). Remplace l'ancien paiement in-app
 * (écrans 32-33) pour la cotisation du cycle, la participation à une
 * cagnotte et le remboursement d'une échéance de prêt.
 *
 * 1. Le membre voit le montant et le compte de dépôt du caissier.
 * 2. Il fait le transfert Mobile Money depuis son téléphone.
 * 3. « J'ai payé le caissier » enregistre la déclaration (transaction
 *    PENDING) ; le caissier confirme la réception depuis le groupe.
 */
export default function DeclarePaymentScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    kind?: Kind;
    groupId?: string;
    eventId?: string;
    loanId?: string;
    installment?: string;
    amount?: string;
  }>();
  const kind: Kind = params.kind ?? (params.eventId ? 'event' : params.loanId ? 'loan' : 'contribution');

  const [groupId, setGroupId] = useState<string | null>(params.groupId ?? null);
  const [amount, setAmount] = useState<number | null>(params.amount ? Number(params.amount) : null);
  const [account, setAccount] = useState<CashierAccountDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [declared, setDeclared] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Prêt : le groupe se lit sur le prêt ; cotisation : montant du groupe.
        let gid = params.groupId ?? null;
        if (!gid && params.loanId) {
          const { data } = await loansApi.getOne(params.loanId);
          gid = data.groupId;
        }
        if (!gid) throw new Error('no group');
        const [accountRes, groupRes] = await Promise.all([
          paymentsApi.getCashierAccount(gid),
          kind === 'contribution' && params.amount === undefined ? groupsApi.getOne(gid) : null,
        ]);
        if (cancelled) return;
        setGroupId(gid);
        setAccount(accountRes.data);
        if (groupRes) setAmount(Number(groupRes.data.contributionAmount));
      } catch {
        if (!cancelled) setError(t('payment.declare.loadError'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, params.amount, params.groupId, params.loanId, t]);

  const fmt = (n: number) => `${n.toLocaleString('fr-FR')} FCFA`;

  const declare = async () => {
    if (!groupId || amount === null) return;
    setSending(true);
    setError(null);
    try {
      if (kind === 'loan') {
        await loansApi.prepareRepayment(params.loanId ?? '', Number(params.installment));
      } else {
        await paymentsApi.prepareContribution(
          groupId,
          account?.depositAccount?.provider ?? 'MTN_MOMO',
          kind === 'event' ? params.eventId : undefined,
          kind === 'event' ? amount : undefined,
        );
      }
      setDeclared(true);
    } catch (e) {
      const message = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
      setError(message ?? t('payment.declare.declareError'));
    } finally {
      setSending(false);
    }
  };

  const confirmDeclare = () =>
    Alert.alert(
      t('payment.declare.alertTitle'),
      t('payment.declare.alertBody', { amount: fmt(amount ?? 0) }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.confirm'), onPress: declare },
      ],
    );

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.content}>
        <Pressable onPress={router.back} hitSlop={12} style={styles.backRow}>
          <Text style={styles.backText}>‹ {t('common.back')}</Text>
        </Pressable>

        {loading ? (
          <ActivityIndicator size="large" color={colors.goldDark} style={styles.spinner} />
        ) : declared ? (
          <View style={styles.doneBox}>
            <Text style={styles.doneIcon}>✓</Text>
            <Text style={styles.title}>{t('payment.declare.doneTitle')}</Text>
            <Text style={styles.subtitle}>
              {t('payment.declare.doneText', {
                amount: fmt(amount ?? 0),
                name: account?.cashierName ?? t('membersScreen.settlementCashier'),
              })}
            </Text>
          </View>
        ) : (
          <>
            <Text style={styles.title}>{t(`payment.declare.title_${kind}`)}</Text>

            <View style={styles.amountCard}>
              <Text style={styles.amountLabel}>{t('payment.declare.amountLabel')}</Text>
              <Text style={styles.amountValue}>{fmt(amount ?? 0)}</Text>
            </View>

            <View style={styles.payCard}>
              {account?.depositAccount ? (
                <>
                  <Text style={styles.step}>
                    {t('payment.declare.step1', {
                      name: account.cashierName ?? t('membersScreen.settlementCashier'),
                    })}
                  </Text>
                  <Text style={styles.payAccount}>
                    {account.depositAccount.provider
                      ? `${PROVIDER_LABEL[account.depositAccount.provider]} · `
                      : ''}
                    {account.depositAccount.phoneNumber}
                  </Text>
                  <Text style={styles.step}>{t('payment.declare.step2')}</Text>
                </>
              ) : (
                <Text style={styles.step}>{t('membersScreen.settlementNoDepositAccount')}</Text>
              )}
              <Text style={styles.hint}>{t('payment.declare.hint')}</Text>
            </View>

            {error ? <Text style={styles.errorText}>{error}</Text> : null}
          </>
        )}
      </View>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        {!declared && !loading && groupId ? (
          <AppButton
            label={sending ? t('payment.declare.sending') : t('payment.declare.declareButton')}
            onPress={confirmDeclare}
            disabled={sending || amount === null || !account?.depositAccount}
          />
        ) : null}
        <AppButton
          label={declared ? t('membersScreen.settlementBackToGroup') : t('common.cancel')}
          variant={declared ? 'primary' : 'ghost'}
          onPress={() =>
            declared && groupId
              ? router.replace({ pathname: '/group/[id]', params: { id: groupId } })
              : router.back()
          }
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.creamLight },
  content: { flex: 1, paddingHorizontal: spacing.md },
  backRow: { alignSelf: 'flex-start', marginTop: spacing.sm, marginBottom: spacing.md },
  backText: { fontFamily: fonts.inter.medium, fontSize: 13, color: colors.navy },
  spinner: { marginVertical: spacing.xl },
  title: { fontFamily: fonts.fraunces.semiBold, fontSize: 22, color: colors.navyDark, marginBottom: spacing.md },
  subtitle: { fontFamily: fonts.inter.regular, fontSize: 13, color: colors.inkSoft, lineHeight: 19, textAlign: 'center' },
  amountCard: {
    borderWidth: 1.5, borderColor: colors.goldDark, borderRadius: radii.md,
    padding: spacing.md, alignItems: 'center', marginBottom: spacing.md,
  },
  amountLabel: { fontFamily: fonts.inter.medium, fontSize: 12, color: colors.inkSoft },
  amountValue: { fontFamily: fonts.mono.medium, fontSize: 26, color: colors.navyDark, marginTop: spacing.xs },
  payCard: {
    borderWidth: 1, borderColor: colors.sand, borderRadius: radii.md,
    backgroundColor: colors.cream, padding: spacing.md, gap: spacing.sm,
  },
  step: { fontFamily: fonts.inter.regular, fontSize: 12.5, color: colors.navyDark, lineHeight: 18 },
  payAccount: { fontFamily: fonts.mono.medium, fontSize: 15, color: colors.navyDark },
  hint: { fontFamily: fonts.inter.regular, fontSize: 11.5, color: colors.inkSoft, lineHeight: 16 },
  doneBox: { alignItems: 'center', marginTop: spacing.xl, paddingHorizontal: spacing.md },
  doneIcon: { fontSize: 40, color: colors.success, marginBottom: spacing.md },
  errorText: { fontFamily: fonts.inter.medium, fontSize: 12, color: colors.danger, marginTop: spacing.md },
  footer: { paddingHorizontal: spacing.md + 2, gap: spacing.sm },
});
