import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppButton } from '../../../src/components/AppButton';
import { groupsApi, type DebtSummaryDto } from '../../../src/services/endpoints/groups';
import { colors, fonts, radii, spacing } from '../../../src/theme';

const PROVIDER_LABEL: Record<string, string> = {
  MTN_MOMO: 'MTN MoMo',
  ORANGE_MONEY: 'Orange Money',
};

/**
 * Régulariser ma dette (point 3.5). Option A : le membre paie le caissier
 * sur le compte de dépôt du groupe, puis déclare ce paiement ; le
 * caissier confirme la réception depuis le détail du groupe, ce qui
 * réduit la dette. Aucun paiement in-app.
 */
export default function DebtPaymentScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [summary, setSummary] = useState<DebtSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const { data } = await groupsApi.getDebt(id);
      setSummary(data);
      setError(null);
    } catch {
      setError(t('debtScreen.loadError'));
    } finally {
      setLoading(false);
    }
  }, [id, t]);

  useEffect(() => {
    load();
  }, [load]);

  const fmt = (n: number) => `${n.toLocaleString('fr-FR')} FCFA`;

  const declare = async () => {
    if (!id) return;
    setSending(true);
    try {
      await groupsApi.declareDebtPayment(id);
      await load();
    } catch {
      setError(t('debtScreen.declareError'));
    } finally {
      setSending(false);
    }
  };

  const confirmDeclare = () =>
    Alert.alert(
      t('debtScreen.declareAlertTitle'),
      t('debtScreen.declareAlertBody', { amount: fmt(summary?.outstandingDebt ?? 0) }),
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
        ) : !summary ? (
          <Text style={styles.errorText}>{error ?? t('debtScreen.loadError')}</Text>
        ) : (
          <>
            <Text style={styles.title}>{t('debtScreen.title')}</Text>
            <Text style={styles.subtitle}>{t('debtScreen.subtitle')}</Text>

            <View style={styles.card}>
              <View style={styles.cardRow}>
                <Text style={[styles.cardLabel, styles.due]}>{t('debtScreen.debtLabel')}</Text>
                <Text style={[styles.cardValue, styles.due]}>{fmt(summary.outstandingDebt)}</Text>
              </View>
              {summary.pendingAmount > 0 ? (
                <View style={[styles.cardRow, styles.cardRowBorder]}>
                  <Text style={styles.cardLabel}>{t('debtScreen.pendingLabel')}</Text>
                  <Text style={styles.cardValue}>{fmt(summary.pendingAmount)}</Text>
                </View>
              ) : null}
            </View>

            <View style={styles.payCard}>
              {summary.depositAccount ? (
                <>
                  <Text style={styles.payText}>
                    {t('membersScreen.settlementPayTo', {
                      name: summary.cashierName ?? t('membersScreen.settlementCashier'),
                    })}
                  </Text>
                  <Text style={styles.payAccount}>
                    {summary.depositAccount.provider
                      ? `${PROVIDER_LABEL[summary.depositAccount.provider]} · `
                      : ''}
                    {summary.depositAccount.phoneNumber}
                  </Text>
                </>
              ) : (
                <Text style={styles.payText}>{t('membersScreen.settlementNoDepositAccount')}</Text>
              )}
              <Text style={styles.payHint}>
                {summary.pendingAmount > 0
                  ? t('debtScreen.pendingHint')
                  : summary.canDeclare
                    ? t('debtScreen.declareHint')
                    : summary.outstandingDebt > 0
                      ? t('debtScreen.exitHint')
                      : t('debtScreen.noDebt')}
              </Text>
            </View>

            {error ? <Text style={styles.errorText}>{error}</Text> : null}
          </>
        )}
      </View>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        {summary?.canDeclare ? (
          <AppButton
            label={sending ? t('debtScreen.declaring') : t('debtScreen.declareButton')}
            onPress={confirmDeclare}
            disabled={sending}
          />
        ) : null}
        <AppButton label={t('membersScreen.settlementBackToGroup')} variant="ghost" onPress={router.back} />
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
  title: { fontFamily: fonts.fraunces.semiBold, fontSize: 22, color: colors.navyDark, marginBottom: spacing.sm },
  subtitle: { fontFamily: fonts.inter.regular, fontSize: 12.5, color: colors.inkSoft, lineHeight: 18, marginBottom: spacing.lg },
  card: {
    borderWidth: 1, borderColor: colors.sand, borderRadius: radii.md,
    backgroundColor: colors.creamLight, paddingHorizontal: spacing.md, marginBottom: spacing.md,
  },
  cardRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: spacing.sm + 2, gap: spacing.sm },
  cardRowBorder: { borderTopWidth: 1, borderTopColor: colors.sand },
  cardLabel: { flex: 1, fontFamily: fonts.inter.regular, fontSize: 12.5, color: colors.inkSoft },
  cardValue: { fontFamily: fonts.mono.medium, fontSize: 12.5, color: colors.navyDark },
  due: { color: colors.danger },
  payCard: {
    borderWidth: 1, borderColor: colors.sand, borderRadius: radii.md,
    backgroundColor: colors.cream, padding: spacing.md, gap: spacing.xs + 2,
  },
  payText: { fontFamily: fonts.inter.regular, fontSize: 12.5, color: colors.navyDark, lineHeight: 18 },
  payAccount: { fontFamily: fonts.mono.medium, fontSize: 14, color: colors.navyDark },
  payHint: { fontFamily: fonts.inter.regular, fontSize: 11.5, color: colors.inkSoft, lineHeight: 16 },
  errorText: { fontFamily: fonts.inter.medium, fontSize: 12, color: colors.danger, marginTop: spacing.md },
  footer: { paddingHorizontal: spacing.md + 2, gap: spacing.sm },
});
