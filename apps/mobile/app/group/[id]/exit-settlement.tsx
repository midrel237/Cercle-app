import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppButton } from '../../../src/components/AppButton';
import { groupsApi, type ExitPreviewDto } from '../../../src/services/endpoints/groups';
import { colors, fonts, radii, spacing } from '../../../src/theme';

const PROVIDER_LABEL: Record<string, string> = {
  MTN_MOMO: 'MTN MoMo',
  ORANGE_MONEY: 'Orange Money',
};

/**
 * Écran 53 — Règlement de sortie (membre dont le tour est déjà passé et
 * dont la sortie a été validée). Le solde = une cotisation par cycle
 * restant + ses retards. Option A : Cercle ne détient pas les fonds — le
 * membre paie le caissier sur le compte de dépôt du groupe, puis le
 * caissier confirme la réception depuis le détail du groupe, ce qui rend
 * la sortie effective. Aucun paiement in-app ici (le flux pin-prompt
 * enregistrerait une simple cotisation).
 */
export default function ExitSettlementScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [preview, setPreview] = useState<ExitPreviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await groupsApi.exitPreview(id);
        if (!cancelled) setPreview(data);
      } catch {
        if (!cancelled) setError(t('membersScreen.exitPreviewError'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  const fmt = (n: number) => `${n.toLocaleString('fr-FR')} FCFA`;
  const pending = preview?.exitStatus === 'SETTLEMENT_PENDING';
  const remainingAmount = (preview?.remainingCycles ?? 0) * (preview?.contributionAmount ?? 0);
  const total = pending ? (preview?.pendingSettlementAmount ?? 0) : (preview?.amountToSettle ?? 0);

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.content}>
        <Pressable onPress={router.back} hitSlop={12} style={styles.backRow}>
          <Text style={styles.backText}>‹ {t('common.back')}</Text>
        </Pressable>

        {loading ? (
          <ActivityIndicator size="large" color={colors.goldDark} style={styles.spinner} />
        ) : error || !preview ? (
          <Text style={styles.errorText}>{error ?? t('membersScreen.exitPreviewError')}</Text>
        ) : (
          <>
            <Text style={styles.title}>{t('membersScreen.settlementTitle')}</Text>
            <Text style={styles.subtitle}>{t('membersScreen.settlementSubtitle')}</Text>

            <View style={styles.card}>
              <View style={styles.cardRow}>
                <Text style={styles.cardLabel}>
                  {t('membersScreen.settlementRemaining', {
                    count: preview.remainingCycles,
                    amount: preview.contributionAmount.toLocaleString('fr-FR'),
                  })}
                </Text>
                <Text style={styles.cardValue}>{fmt(remainingAmount)}</Text>
              </View>
              <View style={[styles.cardRow, styles.cardRowBorder]}>
                <Text style={styles.cardLabel}>{t('membersScreen.settlementArrears')}</Text>
                <Text style={styles.cardValue}>{fmt(preview.outstandingDebt)}</Text>
              </View>
              <View style={[styles.cardRow, styles.cardRowBorder]}>
                <Text style={[styles.cardLabel, styles.due]}>{t('membersScreen.settlementDue')}</Text>
                <Text style={[styles.cardValue, styles.due]}>{fmt(total)}</Text>
              </View>
            </View>

            <View style={styles.payCard}>
              {preview.depositAccount ? (
                <>
                  <Text style={styles.payText}>
                    {t('membersScreen.settlementPayTo', {
                      name: preview.cashierName ?? t('membersScreen.settlementCashier'),
                    })}
                  </Text>
                  <Text style={styles.payAccount}>
                    {preview.depositAccount.provider
                      ? `${PROVIDER_LABEL[preview.depositAccount.provider]} · `
                      : ''}
                    {preview.depositAccount.phoneNumber}
                  </Text>
                </>
              ) : (
                <Text style={styles.payText}>{t('membersScreen.settlementNoDepositAccount')}</Text>
              )}
              <Text style={styles.payHint}>
                {t(pending ? 'membersScreen.settlementPendingHint' : 'membersScreen.settlementBeforeApprovalHint')}
              </Text>
            </View>
          </>
        )}
      </View>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        <AppButton label={t('membersScreen.settlementBackToGroup')} onPress={router.back} />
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
  footer: { paddingHorizontal: spacing.md + 2 },
});
