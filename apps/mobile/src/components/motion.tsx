import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  TextProps,
  View,
  ViewStyle,
} from 'react-native';
import { colors, fonts } from '../theme';

/**
 * Bibliothèque de micro-animations Cercle — guidée par le skill
 * `animate-expo` (Emil Kowalski). Règles clefs appliquées :
 *   - transform + opacity uniquement (zero layout pass).
 *   - durées courtes (press 100-150ms, state 150-200ms, modales ~300ms).
 *   - easing fort ease-out (bezier 0.23, 1, 0.32, 1), jamais ease-in.
 *   - jamais scale(0) — toujours scale(0.9-0.97) + opacity 0.
 *   - haptics prêts à être branchés (expo-haptics) sur les events "commit".
 *
 * Toujours sur `useNativeDriver: true` sauf CountUp (lecture JS obligatoire).
 * On garde core `Animated` pour éviter la bascule New-Architecture ;
 * la migration Reanimated 4 reste la bonne cible long terme.
 */

// Courbes signature — reprises du skill.
export const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
export const EASE_IN_OUT = Easing.bezier(0.77, 0, 0.175, 1);
export const EASE_SHEET = Easing.bezier(0.32, 0.72, 0, 1);

// Durées standard
export const DUR = {
  press: 120,
  stateFast: 160,
  state: 200,
  modal: 300,
} as const;

// ---------------------------------------------------------------- FadeIn ---

export function FadeIn({
  children,
  delay = 0,
  dy = 0,
  duration = DUR.modal,
  style,
}: {
  children: React.ReactNode;
  delay?: number;
  dy?: number;
  duration?: number;
  style?: ViewStyle;
}) {
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(dy)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration,
        delay,
        useNativeDriver: true,
        easing: EASE_OUT,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration,
        delay,
        useNativeDriver: true,
        easing: EASE_OUT,
      }),
    ]).start();
  }, [opacity, translateY, delay, duration]);

  return (
    <Animated.View style={[style, { opacity, transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}

// -------------------------------------------------------------- SlideIn ---

/**
 * Entrée directionnelle (gauche/droite/haut/bas). Utile pour hero cards,
 * en-têtes de section, ou pour accompagner une transition d'écran.
 */
export function SlideIn({
  children,
  from = 'bottom',
  distance = 24,
  delay = 0,
  duration = DUR.modal,
  style,
}: {
  children: React.ReactNode;
  from?: 'top' | 'bottom' | 'left' | 'right';
  distance?: number;
  delay?: number;
  duration?: number;
  style?: ViewStyle;
}) {
  const initial = from === 'top' || from === 'left' ? -distance : distance;
  const axis = from === 'left' || from === 'right' ? 'translateX' : 'translateY';
  const opacity = useRef(new Animated.Value(0)).current;
  const offset = useRef(new Animated.Value(initial)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration, delay, useNativeDriver: true, easing: EASE_OUT }),
      Animated.timing(offset, { toValue: 0, duration, delay, useNativeDriver: true, easing: EASE_OUT }),
    ]).start();
  }, [opacity, offset, delay, duration]);

  return (
    <Animated.View style={[style, { opacity, transform: [{ [axis]: offset } as never] }]}>
      {children}
    </Animated.View>
  );
}

// --------------------------------------------------------------- Stagger ---

/**
 * Liste en cascade : chaque enfant apparaît décalé de step ms. Wrapper
 * les cartes/rangées d'une liste — pattern signature des maquettes.
 * Stagger ≈ 30-80ms (plus = lent, moins = simultané).
 */
export function Stagger({
  children,
  step = 50,
  initialDelay = 60,
  dy = 14,
  style,
}: {
  children: React.ReactNode;
  step?: number;
  initialDelay?: number;
  dy?: number;
  style?: ViewStyle;
}) {
  return (
    <View style={style}>
      {React.Children.map(children, (child, i) => {
        if (!React.isValidElement(child)) return child;
        return (
          <FadeIn key={child.key ?? i} delay={initialDelay + i * step} dy={dy}>
            {child}
          </FadeIn>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------- PopIn ---

/** Ressort de type spring — succès, badges, icônes de validation. */
export function PopIn({
  children,
  delay = 0,
  scale = 0.92,
  style,
}: {
  children: React.ReactNode;
  delay?: number;
  scale?: number;
  style?: ViewStyle;
}) {
  const a = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(a, {
      toValue: 1,
      speed: 14,
      bounciness: 7,
      delay,
      useNativeDriver: true,
    }).start();
  }, [a, delay]);

  const interp = a.interpolate({
    inputRange: [0, 1],
    outputRange: [scale, 1],
  });

  return (
    <Animated.View style={[style, { opacity: a, transform: [{ scale: interp }] }]}>
      {children}
    </Animated.View>
  );
}

// --------------------------------------------------------------- CountUp ---

/**
 * Montant qui compte de 0 à sa valeur — gros chiffres (TOUR ACTUEL,
 * RESTE À REMBOURSER, COLLECTE). Formate en fr-FR.
 */
export function CountUp({
  value,
  duration = 900,
  delay = 150,
  prefix = '',
  suffix = '',
  style,
}: {
  value: number;
  duration?: number;
  delay?: number;
  prefix?: string;
  suffix?: string;
  style?: TextProps['style'];
}) {
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (!Number.isFinite(value) || value <= 0) {
      setDisplay(Number.isFinite(value) ? Math.round(value) : 0);
      return;
    }
    const a = new Animated.Value(0);
    const listener = a.addListener(({ value: v }) => setDisplay(Math.round(v)));
    Animated.timing(a, {
      toValue: value,
      duration,
      delay,
      useNativeDriver: false,
      easing: EASE_OUT,
    }).start(() => a.removeListener(listener));
    return () => a.removeListener(listener);
  }, [value, duration, delay]);

  return (
    <Text style={[style, { fontFamily: fonts.mono.semiBold }]}>
      {prefix}
      {display.toLocaleString('fr-FR')}
      {suffix}
    </Text>
  );
}

// -------------------------------------------------------- PressableScale ---

/**
 * Touchable qui se rétracte au toucher. Specs du skill :
 *  - 100-150ms (on vise 120ms).
 *  - scale 0.97 (pas moins — scale 0.9 lit "bouton cassé").
 *  - feedback sur press-in, commit sur press-out.
 *  - hitSlop 12 + pressRetentionOffset 16 pour tolérer la dérive du doigt.
 */
export function PressableScale({
  children,
  onPress,
  onLongPress,
  disabled,
  style,
  hitSlop = 12,
  pressScale = 0.97,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  style?: ViewStyle;
  hitSlop?: number;
  pressScale?: number;
}) {
  const scale = useRef(new Animated.Value(1)).current;

  const animate = (to: number) => {
    Animated.timing(scale, {
      toValue: to,
      duration: DUR.press,
      easing: EASE_OUT,
      useNativeDriver: true,
    }).start();
  };

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={hitSlop}
      pressRetentionOffset={16}
      onPressIn={() => !disabled && animate(pressScale)}
      onPressOut={() => animate(1)}
    >
      <Animated.View style={[style, { transform: [{ scale }] }]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}

// --------------------------------------------------------- RotationPulse ---

/**
 * La roue de rotation, motif signature du produit. Cercle doré qui
 * tourne lentement en boucle — décoratif, léger.
 */
export function RotationPulse({
  size = 28,
  color = colors.gold,
  style,
}: {
  size?: number;
  color?: string;
  style?: ViewStyle;
}) {
  const rotate = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.timing(rotate, {
        toValue: 1,
        duration: 9000,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    ).start();
  }, [rotate]);

  const spin = rotate.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <Animated.View
      style={[
        styles.rotationRing,
        { width: size, height: size, borderRadius: size / 2, borderColor: color },
        { transform: [{ rotate: spin }] },
        style,
      ]}
    />
  );
}

// --------------------------------------------------------------- GlowPulse ---

/** Halo pulsé autour d'une carte clé (cagnotte ouverte, score). */
export function GlowPulse({
  children,
  color = colors.gold,
  delay = 0,
}: {
  children: React.ReactNode;
  color?: string;
  delay?: number;
}) {
  const a = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(a, { toValue: 1, duration: 1600, delay, useNativeDriver: true }),
        Animated.timing(a, { toValue: 0, duration: 1600, useNativeDriver: true }),
      ]),
    ).start();
  }, [a, delay]);

  const shadowOpacity = a.interpolate({ inputRange: [0, 1], outputRange: [0, 0.45] });

  return (
    <Animated.View style={{ shadowColor: color, shadowOpacity, shadowRadius: 14, shadowOffset: { width: 0, height: 2 }, elevation: 6 }}>
      {children}
    </Animated.View>
  );
}

// ---------------------------------------------------------------- Shimmer ---

/**
 * Skeleton loader — barre translucide qui glisse. Remplace les spinners
 * sur les chargements de liste ; donne la sensation que l'UI est déjà
 * construite, juste à remplir.
 *
 * `transform: translateX` + opacity uniquement : zéro layout pass.
 */
export function Shimmer({
  width = '100%',
  height = 14,
  radius = 6,
  style,
}: {
  width?: number | `${number}%`;
  height?: number;
  radius?: number;
  style?: ViewStyle;
}) {
  const t = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.timing(t, {
        toValue: 1,
        duration: 1300,
        easing: EASE_IN_OUT,
        useNativeDriver: true,
      }),
    ).start();
  }, [t]);

  // Opacité qui respire (sans gradient, pour rester 0 dépendance).
  const opacity = t.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.5, 1, 0.5] });

  return (
    <Animated.View
      style={[
        {
          width: width as never,
          height,
          borderRadius: radius,
          backgroundColor: colors.lavenderPale,
          opacity,
        },
        style,
      ]}
    />
  );
}

/** Groupe de 3 lignes shimmer prêtes pour un placeholder de carte. */
export function ShimmerCard({ style }: { style?: ViewStyle }) {
  return (
    <View
      style={[
        {
          padding: 16,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.sand,
          backgroundColor: colors.creamLight,
          gap: 10,
        },
        style,
      ]}
    >
      <Shimmer height={12} width={'45%'} />
      <Shimmer height={22} width={'70%'} />
      <Shimmer height={10} width={'55%'} />
    </View>
  );
}

// ---------------------------------------------------------- SuccessCheck ---

/**
 * Badge de succès : le disque "pop-in" avec un spring, la coche arrive
 * juste après. Deux timings décalés pour une sensation "composée" plutôt
 * que "tout d'un coup". Sert pour l'écran reçu, confirmation KYC, etc.
 */
export function SuccessCheck({
  size = 72,
  color = colors.success,
  tickColor = colors.white,
}: {
  size?: number;
  color?: string;
  tickColor?: string;
}) {
  const disc = useRef(new Animated.Value(0)).current;
  const tick = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.sequence([
      Animated.spring(disc, { toValue: 1, speed: 12, bounciness: 9, useNativeDriver: true }),
      Animated.timing(tick, { toValue: 1, duration: 220, easing: EASE_OUT, useNativeDriver: true }),
    ]).start();
  }, [disc, tick]);

  const discScale = disc.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] });
  const tickScale = tick.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });

  return (
    <Animated.View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: disc,
          transform: [{ scale: discScale }],
        },
      ]}
    >
      <Animated.Text
        style={{
          fontSize: size * 0.5,
          color: tickColor,
          fontFamily: fonts.inter.bold,
          opacity: tick,
          transform: [{ scale: tickScale }],
          lineHeight: size * 0.55,
        }}
      >
        ✓
      </Animated.Text>
    </Animated.View>
  );
}

// ------------------------------------------------------- AnimatedTabPill ---

interface TabLayout { x: number; width: number }

/**
 * Indicateur segmenté : une pastille absolument positionnée qui glisse
 * entre les onglets mesurés via `onLayout`. Point exact autorisé par le
 * skill pour animer `width` : l'élément est absolute, sans enfants.
 *
 * Usage :
 *   const [layouts, setLayouts] = useState<Record<string, TabLayout>>({});
 *   <View>
 *     {tabs.map(t => (
 *       <Pressable key={t.id}
 *         onLayout={e => setLayouts(l => ({ ...l, [t.id]: e.nativeEvent.layout }))}
 *         onPress={() => setActive(t.id)}>
 *         <Text>{t.label}</Text>
 *       </Pressable>
 *     ))}
 *     <AnimatedTabPill layout={layouts[active]} />
 *   </View>
 */
export function AnimatedTabPill({
  layout,
  color = colors.gold,
  height = 3,
  style,
}: {
  layout: TabLayout | undefined;
  color?: string;
  height?: number;
  style?: ViewStyle;
}) {
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!layout) return;
    Animated.parallel([
      Animated.timing(x, {
        toValue: layout.x,
        duration: 260,
        easing: EASE_IN_OUT,
        useNativeDriver: false,
      }),
      Animated.timing(w, {
        toValue: layout.width,
        duration: 260,
        easing: EASE_IN_OUT,
        useNativeDriver: false,
      }),
    ]).start();
  }, [layout, x, w]);

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: 'absolute',
          bottom: 0,
          height,
          borderRadius: height / 2,
          backgroundColor: color,
          transform: [{ translateX: x as unknown as number }],
          width: w as unknown as number,
        },
        style,
      ]}
    />
  );
}

// ---------------------------------------------------------- ProgressBar ---

/**
 * Barre de progression dorée animée — cycle d'un groupe, étape KYC,
 * remboursement. `width` est autorisé ici (règle du skill) car la barre
 * est absolute, sans enfants, dans un conteneur à taille fixe.
 */
export function ProgressBar({
  progress,
  height = 6,
  trackColor = colors.lavenderPale,
  fillColor = colors.gold,
  duration = 600,
  delay = 150,
  style,
}: {
  progress: number; // 0..1
  height?: number;
  trackColor?: string;
  fillColor?: string;
  duration?: number;
  delay?: number;
  style?: ViewStyle;
}) {
  const [trackWidth, setTrackWidth] = useState(0);
  const anim = useRef(new Animated.Value(0)).current;
  const clamped = useMemo(() => Math.max(0, Math.min(1, progress)), [progress]);

  useEffect(() => {
    if (!trackWidth) return;
    Animated.timing(anim, {
      toValue: clamped,
      duration,
      delay,
      easing: EASE_OUT,
      useNativeDriver: false,
    }).start();
  }, [anim, clamped, duration, delay, trackWidth]);

  const fillWidth = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, trackWidth],
  });

  return (
    <View
      style={[{ height, borderRadius: height / 2, backgroundColor: trackColor, overflow: 'hidden' }, style]}
      onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
    >
      <Animated.View
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: fillWidth,
          backgroundColor: fillColor,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  rotationRing: {
    borderWidth: 2,
    borderTopColor: 'transparent',
    borderLeftColor: 'transparent',
  },
});
