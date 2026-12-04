import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppButton } from '../../../src/components/AppButton';
import { FadeIn, Stagger, CountUp, GlowPulse } from '../../../src/components/motion';
import {
  CyclePayoutReadinessDto,
  ExitSettlementItemDto,
  ExitStatus,
  groupsApi,
} from '../../../src/services/endpoints/groups';
import { eventsApi, GroupEventType } from '../../../src/services/endpoints/events';
import { paymentsApi, type PendingPaymentDto } from '../../../src/services/endpoints/payments';
import { useAuthStore } from '../../../src/store/auth.store';
import { colors, fonts, radii, spacing } from '../../../src/theme';

interface CycleStatusMember {
  id: string;
  userId: string;
  fullName: string | null;
  role: 'ADMIN' | 'CASHIER' | 'MEMBER';
  isBeneficiary: boolean;
  contributionStatus: 'PAID' | 'PENDING' | 'LATE';
}

interface CycleStatusResponse {
  cycle: {
    id: string;
    cycleNumber: number;
    dueDate: string;
    expectedAmount: string | null;
    beneficiaryUserId: string;
  } | null;
  contributionAmount: string;
  members: CycleStatusMember[];
  payout?: CyclePayoutReadinessDto;
}

interface GroupInfo {
  id: string;
  name: string;
  mode: 'ROTATIVE' | 'INTERNAL_LOAN' | 'MIXED';
  contributionAmount: string;
  cashierMemberId: string | null;
  depositAccountProvider: string | null;
  members: { userId: string; exitStatus: ExitStatus; isActive: boolean; outstandingDebt: string }[];
}

interface OpenEventSummary {
  id: string;
  type: GroupEventType;
  customLabel: string | null;
  beneficiary: { id: string; fullName: string | null } | null;
}

const TYPE_LABEL: Record<GroupEventType, string> = {
  DEUIL: 'Deuil',
  ANNIVERSAIRE: 'Anniversaire',
  NAISSANCE: 'Naissance',
  MARIAGE: 'Mariage',
  MALADIE: 'Maladie',
  AUTRE: 'Autre',
};

/**
 * Écran 31 — Détail du groupe / Rotation. Charge le groupe
 * (GET /groups/:id), le statut du cycle actif
 * (GET /groups/:id/cycle-status) et les cagnottes ouvertes
 * (GET /events/group/:id — Phase 5, maquette : « Évènements — 1 cagnotte
 * ouverte · Deuil, Naissance »). « Payer ma cotisation » mène au flux
 * paiement (écran 32, Phase 3). Le lien « Règles du groupe » ouvre
 * l'écran 26 (montant, pénalité, caissier, compte de dépôt, clôture).
 *
 * Micro-animations : le montant du TOUR ACTUEL compte de 0 à sa valeur
 * (CountUp) au sein d'une carte à halo pulsé (GlowPulse — motif roue),
 * la liste des cotisations apparaît en cascade (Stagger).
 */
export default function GroupDetailScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const user = useAuthStore((s) => s.user);

  const [group, setGroup] = useState<GroupInfo | null>(null);
  const [status, setStatus] = useState<CycleStatusResponse | null>(null);
  const [openEvents, setOpenEvents] = useState<OpenEventSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payingOut, setPayingOut] = useState(false);
  const [settlements, setSettlements] = useState<ExitSettlementItemDto[]>([]);
  const [canConfirmSettlements, setCanConfirmSettlements] = useState(false);
  const [confirmingSettlement, setConfirmingSettlement] = useState<string | null>(null);
  const [pendingPayments, setPendingPayments] = useState<PendingPaymentDto[]>([]);
  const [canConfirmPayments, setCanConfirmPayments] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [groupRes, statusRes, eventsRes, settlementsRes, paymentsRes] = await Promise.all([
        groupsApi.getOne(id),
        groupsApi.getCycleStatus(id),
        eventsApi.listForGroup(id).catch(() => null),
        groupsApi.listExitSettlements(id).catch(() => null),
        paymentsApi.listPending(id).catch(() => null),
      ]);
      setPendingPayments(paymentsRes?.data.items ?? []);
      setCanConfirmPayments(paymentsRes?.data.canConfirm ?? false);
      setSettlements(settlementsRes?.data.items ?? []);
      setCanConfirmSettlements(settlementsRes?.data.canConfirm ?? false);
      setGroup(groupRes.data);
      setStatus(statusRes.data);
      setOpenEvents(
        (eventsRes?.data?.events ?? []).filter((e: { status: string }) => e.status === 'OPEN'),
      );
      setError(null);
    } catch {
      setError(t('groupDetail.loadError'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id, t]);

  useEffect(() => {
    load();
  }, [load]);

  const myMember = status?.members.find((m) => m.userId === user?.id);
  const beneficiary = status?.members.find((m) => m.isBeneficiary);
  const daysLeft = status?.cycle
    ? Math.max(0, Math.ceil((new Date(status.cycle.dueDate).getTime() - Date.now()) / 86400000))
    : null;

  const payout = status?.payout;
  const beneficiaryName = beneficiary?.fullName ?? t('groupDetail.unnamed');

  const submitPayout = async () => {
    if (!id || !status?.cycle || !payout) return;
    setPayingOut(true);
    try {
      const { data } = await groupsApi.confirmPayout(id, status.cycle.id);
      const expected = Number(status.cycle.expectedAmount ?? 0);
      const rate = expected > 0 ? Math.min(100, Math.round((data.collectedAmount / expected) * 100)) : 100;
      router.replace({
        pathname: '/group/[id]/cycle-completed',
        params: {
          id,
          name: data.groupName,
          cycle: String(data.cycleNumber),
          distributed: String(data.paidOutAmount),
          rate: String(rate),
          defaulters: String(data.defaulters.length),
        },
      });
    } catch {
      setError(t('groupDetail.confirmPayoutError'));
      setPayingOut(false);
      load();
    }
  };

  const confirmPayout = () =>
    Alert.alert(
      t('groupDetail.confirmPayoutAlertTitle'),
      t('groupDetail.confirmPayoutAlertBody', { name: beneficiaryName }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('groupDetail.confirmPayoutAction'), onPress: submitPayout },
      ],
    );

  // Sortie validée mais règlement (retards + cycles restants) pas encore
  // confirmé par le caissier : le membre reste actif jusque-là.
  const myGroupMember = group?.members.find((m) => m.userId === user?.id);
  const mySettlementPending = myGroupMember?.exitStatus === 'SETTLEMENT_PENDING';
  // Dette de cotisation (tours versés sans ma part) — hors sortie en cours,
  // où elle est incluse dans le règlement de sortie.
  const myDebt = mySettlementPending ? 0 : Number(myGroupMember?.outstandingDebt ?? 0);

  const submitPaymentDecision = async (item: PendingPaymentDto, done: boolean) => {
    if (!id) return;
    setConfirmingSettlement(`payment:${item.transactionId}`);
    try {
      await paymentsApi.decide(id, item.transactionId, done);
    } catch {
      setError(t('groupDetail.exitSettlementConfirmError'));
    } finally {
      setConfirmingSettlement(null);
      load();
    }
  };

  const decidePayment = (item: PendingPaymentDto, done: boolean) => {
    const vars = {
      name: item.fullName ?? t('groupDetail.unnamed'),
      amount: item.amount.toLocaleString('fr-FR'),
    };
    Alert.alert(
      t('groupDetail.exitSettlementAlertTitle'),
      t(
        item.direction === 'OUT'
          ? 'groupDetail.paymentAlertPaidOut'
          : done
            ? 'groupDetail.paymentAlertReceived'
            : 'groupDetail.paymentAlertRejected',
        vars,
      ),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.confirm'), onPress: () => submitPaymentDecision(item, done) },
      ],
    );
  };

  const submitSettlement = async (item: ExitSettlementItemDto) => {
    if (!id) return;
    setConfirmingSettlement(`${item.memberId}:${item.direction}`);
    try {
      await groupsApi.confirmExitSettlement(id, item.memberId, item.direction);
    } catch {
      setError(t('groupDetail.exitSettlementConfirmError'));
    } finally {
      setConfirmingSettlement(null);
      load();
    }
  };

  const confirmSettlement = (item: ExitSettlementItemDto) => {
    const vars = {
      name: item.fullName ?? t('groupDetail.unnamed'),
      amount: item.amount.toLocaleString('fr-FR'),
    };
    Alert.alert(
      t('groupDetail.exitSettlementAlertTitle'),
      t(
        item.direction === 'SETTLEMENT'
          ? 'groupDetail.exitSettlementAlertReceived'
          : 'groupDetail.exitSettlementAlertRefunded',
        vars,
      ),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.confirm'), onPress: () => submitSettlement(item) },
      ],
    );
  };

  const statusDot = (s: CycleStatusMember['contributionStatus']) =>
    s === 'PAID' ? colors.success : s === 'LATE' ? colors.danger : colors.gold;

  const statusLabel = (s: CycleStatusMember['contributionStatus']) =>
    s === 'PAID'
      ? t('groupDetail.statusPaid')
      : s === 'LATE'
        ? t('groupDetail.statusLate')
        : t('groupDetail.statusPending');

  const roleLabel = (role: CycleStatusMember['role']) =>
    role === 'ADMIN'
      ? t('groupDetail.roleAdmin')
      : role === 'CASHIER'
        ? t('groupDetail.roleCashier')
        : null;

  if (loading) {
    return (
      <View style={[styles.container, styles.center, { paddingTop: insets.top }]}>
        <ActivityIndicator size="large" color={colors.goldDark} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={load} tintColor={colors.goldDark} />
        }
      >
        <Pressable onPress={router.back} hitSlop={12} style={styles.backRow}>
          <Text style={styles.backText}>‹ {t('common.back')}</Text>
        </Pressable>

        <FadeIn dy={10}>
          <Text style={styles.groupName}>{group?.name}</Text>
          {status?.cycle ? (
            <Text style={styles.cycleLine}>
              {t('groupDetail.cycleOf', {
                current: status.cycle.cycleNumber,
                total: status.members.length,
              })}
            </Text>
          ) : (
            <Text style={styles.cycleLine}>{t('groupDetail.noActiveCycle')}</Text>
          )}
        </FadeIn>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        {status?.cycle ? (
          <GlowPulse>
            <View style={styles.potCard}>
              <Text style={styles.potLabel}>{t('groupDetail.currentPot')}</Text>
              <CountUp
                value={Number(status.cycle.expectedAmount ?? 0)}
                suffix=" FCFA"
                style={styles.potAmount}
              />
              {payout ? (
                <Text style={styles.beneficiaryLine}>
                  {t('groupDetail.collectedLine', {
                    collected: payout.collectedAmount.toLocaleString('fr-FR'),
                    expected: Number(status.cycle.expectedAmount ?? 0).toLocaleString('fr-FR'),
                  })}
                </Text>
              ) : null}
              {beneficiary ? (
                <Text style={styles.beneficiaryLine}>
                  {t('groupDetail.beneficiary')}: {beneficiary.fullName ?? t('groupDetail.unnamed')}
                  {daysLeft !== null ? ` · ${t('groupDetail.daysLeft', { count: daysLeft })}` : ''}
                </Text>
              ) : null}
            </View>
          </GlowPulse>
        ) : null}

        {/* Versement du tour (Option A) : visible du seul caissier, une fois
            la collecte complète ou l'échéance passée. */}
        {payout?.canConfirmPayout ? (
          <FadeIn delay={80} dy={10}>
            <View style={styles.payoutCard}>
              <Text style={styles.eventsLinkTitle}>{t('groupDetail.payoutTitle')}</Text>
              <Text style={styles.payoutText}>
                {t(payout.allPaid ? 'groupDetail.payoutReadyAll' : 'groupDetail.payoutReadyPartial', {
                  amount: payout.collectedAmount.toLocaleString('fr-FR'),
                  name: beneficiaryName,
                })}
              </Text>
              <AppButton
                label={t('groupDetail.confirmPayoutButton')}
                onPress={confirmPayout}
                disabled={payingOut}
              />
            </View>
          </FadeIn>
        ) : null}

        {mySettlementPending ? (
          <FadeIn delay={100} dy={10}>
            <Pressable
              style={styles.payoutCard}
              onPress={() => router.push(`/group/${id}/exit-settlement`)}
            >
              <Text style={styles.eventsLinkTitle}>{t('groupDetail.mySettlementTitle')}</Text>
              <Text style={styles.payoutText}>{t('groupDetail.mySettlementText')}</Text>
            </Pressable>
          </FadeIn>
        ) : null}

        {myDebt > 0 ? (
          <FadeIn delay={100} dy={10}>
            <Pressable
              style={styles.payoutCard}
              onPress={() => router.push(`/group/${id}/debt-payment`)}
            >
              <Text style={styles.eventsLinkTitle}>
                {t('groupDetail.myDebtTitle', { amount: myDebt.toLocaleString('fr-FR') })}
              </Text>
              <Text style={styles.payoutText}>{t('groupDetail.myDebtText')}</Text>
            </Pressable>
          </FadeIn>
        ) : null}

        {/* Point 7.6 : paiements déclarés (reçus sur le compte de dépôt) et
            prêts à verser — le caissier confirme. */}
        {canConfirmPayments && pendingPayments.length > 0 ? (
          <FadeIn delay={120} dy={10}>
            <View style={styles.payoutCard}>
              <Text style={styles.eventsLinkTitle}>{t('groupDetail.pendingPaymentsTitle')}</Text>
              {pendingPayments.map((item) => (
                <View key={item.transactionId} style={styles.settlementRow}>
                  <Text style={styles.payoutText}>
                    {t(`groupDetail.pendingPayment_${item.type}`, {
                      name: item.fullName ?? t('groupDetail.unnamed'),
                      amount: item.amount.toLocaleString('fr-FR'),
                      cycle: item.cycleNumber ?? '',
                    })}
                  </Text>
                  <AppButton
                    label={
                      item.direction === 'OUT'
                        ? t('groupDetail.paymentConfirmPaidOut')
                        : t('groupDetail.exitSettlementConfirmReceived')
                    }
                    onPress={() => decidePayment(item, true)}
                    disabled={confirmingSettlement !== null}
                  />
                  {item.direction === 'IN' ? (
                    <AppButton
                      label={t('groupDetail.debtNotReceived')}
                      variant="ghost"
                      onPress={() => decidePayment(item, false)}
                      disabled={confirmingSettlement !== null}
                    />
                  ) : null}
                </View>
              ))}
            </View>
          </FadeIn>
        ) : null}

        {/* Règlements / remboursements de sortie : confirmés par le caissier,
            qui reçoit ou verse l'argent sur son compte de dépôt (Option A). */}
        {canConfirmSettlements && settlements.length > 0 ? (
          <FadeIn delay={120} dy={10}>
            <View style={styles.payoutCard}>
              <Text style={styles.eventsLinkTitle}>{t('groupDetail.exitSettlementsTitle')}</Text>
              {settlements.map((item) => (
                <View key={`${item.memberId}:${item.direction}`} style={styles.settlementRow}>
                  <Text style={styles.payoutText}>
                    {t(
                      item.direction === 'SETTLEMENT'
                        ? 'groupDetail.exitSettlementToReceive'
                        : 'groupDetail.exitSettlementToRefund',
                      {
                        name: item.fullName ?? t('groupDetail.unnamed'),
                        amount: item.amount.toLocaleString('fr-FR'),
                      },
                    )}
                  </Text>
                  <AppButton
                    label={t(
                      item.direction === 'SETTLEMENT'
                        ? 'groupDetail.exitSettlementConfirmReceived'
                        : 'groupDetail.exitSettlementConfirmRefunded',
                    )}
                    onPress={() => confirmSettlement(item)}
                    disabled={confirmingSettlement !== null}
                  />
                </View>
              ))}
            </View>
          </FadeIn>
        ) : null}

        {/* Évènements — maquette écran 31 : « 1 cagnotte ouverte · Deuil,
            Naissance » (Phase 5). */}
        <FadeIn delay={140} dy={10}>
          <Pressable
            style={styles.eventsLink}
            onPress={() => router.push(`/group/${id}/events`)}
          >
            <Text style={styles.eventsLinkTitle}>
              {t('groupDetail.eventsSectionTitle')} ·{' '}
              {t('groupDetail.openEventsCount', { count: openEvents.length })}
            </Text>
            {openEvents.length > 0 ? (
              <Text style={styles.eventsLinkTypes} numberOfLines={1}>
                {openEvents
                  .map((e) => TYPE_LABEL[e.type] ?? e.customLabel ?? '')
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
          </Pressable>
        </FadeIn>

        {/* Statut de cotisation par membre — cascade (Stagger). */}
        <Text style={styles.sectionTitle}>{t('groupDetail.membersSection')}</Text>
        <Stagger style={styles.memberList}>
          {status?.members.map((m) => (
            <View key={m.id} style={styles.memberRow}>
              <View style={[styles.statusDot, { backgroundColor: statusDot(m.contributionStatus) }]} />
              <Text style={styles.memberName} numberOfLines={1}>
                {m.fullName ?? t('groupDetail.unnamed')}
                {m.userId === user?.id ? t('groupDetail.youSuffix') : ''}
                {roleLabel(m.role) ? ` · ${roleLabel(m.role)}` : ''}
                {m.isBeneficiary ? ` · ${t('groupDetail.beneficiaryTag')}` : ''}
              </Text>
              <Text style={styles.memberStatus}>{statusLabel(m.contributionStatus)}</Text>
            </View>
          ))}
        </Stagger>

        <Pressable onPress={() => router.push(`/group/${id}/chat`)} style={styles.chatLink}>
          <Text style={styles.chatLinkText}>{t('groupDetail.openChat')} ›</Text>
        </Pressable>

        {/* Écran 26 — Règles du groupe (montant, pénalité, caissier,
            compte de dépôt, clôture). */}
        <Pressable onPress={() => router.push(`/group/${id}/settings`)} style={styles.chatLink}>
          <Text style={styles.chatLinkText}>{t('groupSettings.title')} ›</Text>
        </Pressable>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        <AppButton
          label={t('groupDetail.payContribution', {
            amount: Number(group?.contributionAmount ?? 0).toLocaleString('fr-FR'),
          })}
          onPress={() =>
            router.push({ pathname: '/payment/declare', params: { kind: 'contribution', groupId: id } })
          }
          disabled={myMember?.contributionStatus === 'PAID'}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.creamLight },
  center: { alignItems: 'center', justifyContent: 'center' },
  content: { paddingHorizontal: spacing.md, paddingBottom: spacing.xl },
  backRow: { alignSelf: 'flex-start', marginTop: spacing.sm, marginBottom: spacing.md },
  backText: { fontFamily: fonts.inter.medium, fontSize: 13, color: colors.navy },
  groupName: { fontFamily: fonts.fraunces.semiBold, fontSize: 24, color: colors.navyDark, marginBottom: 2 },
  cycleLine: { fontFamily: fonts.inter.regular, fontSize: 12.5, color: colors.inkSoft, marginBottom: spacing.lg },
  errorText: { fontFamily: fonts.inter.medium, fontSize: 11.5, color: colors.danger, marginBottom: spacing.sm },
  potCard: {
    borderWidth: 1.5, borderColor: colors.goldDark, borderRadius: radii.md,
    backgroundColor: colors.cream, padding: spacing.md, marginBottom: spacing.md,
  },
  potLabel: { fontFamily: fonts.inter.medium, fontSize: 10.5, color: colors.goldDark, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 },
  potAmount: { fontSize: 24, color: colors.navyDark, marginBottom: 2 },
  beneficiaryLine: { fontFamily: fonts.inter.regular, fontSize: 12, color: colors.inkSoft },
  payoutCard: {
    borderWidth: 1.5, borderColor: colors.success, borderRadius: radii.md,
    backgroundColor: colors.cream, padding: spacing.md, marginBottom: spacing.md, gap: spacing.sm,
  },
  settlementRow: { gap: spacing.xs + 2 },
  payoutText: { fontFamily: fonts.inter.regular, fontSize: 12, color: colors.inkSoft },
  eventsLink: {
    borderWidth: 1, borderColor: colors.gold, borderRadius: radii.md,
    backgroundColor: colors.cream, padding: spacing.md, marginBottom: spacing.xl,
  },
  eventsLinkTitle: { fontFamily: fonts.inter.semiBold, fontSize: 13, color: colors.navyDark, marginBottom: 1 },
  eventsLinkTypes: { fontFamily: fonts.inter.regular, fontSize: 11.5, color: colors.inkSoft },
  sectionTitle: { fontFamily: fonts.fraunces.semiBold, fontSize: 16, color: colors.navyDark, marginBottom: spacing.sm },
  memberList: { gap: spacing.xs + 2, marginBottom: spacing.lg },
  memberRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    borderWidth: 1, borderColor: colors.sand, borderRadius: radii.sm,
    backgroundColor: colors.creamLight, paddingHorizontal: spacing.sm + 2, paddingVertical: spacing.sm,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  memberName: { flex: 1, fontFamily: fonts.inter.medium, fontSize: 12.5, color: colors.navyDark },
  memberStatus: { fontFamily: fonts.inter.medium, fontSize: 11, color: colors.inkSoft },
  chatLink: { alignSelf: 'center', paddingVertical: spacing.xs },
  chatLinkText: { fontFamily: fonts.inter.semiBold, fontSize: 12.5, color: colors.goldDark },
  footer: { paddingHorizontal: spacing.md + 2 },
});
