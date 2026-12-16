/**
 * Rally game visual primitives (pure presentational, typed with shared/types.ts).
 * Two visual themes (shared/theme.ts, read with useTheme() from lib/theme.tsx): 'classic' and
 * 'christmas'. Theme-aware pieces pick their look themselves: answer shapes (OPTION_STYLES[i].Icon
 * / <OptionShape index={i} />), StageBackground's decorations, JoinBanner / Podium (Santa and
 * holly in Christmas only).
 * Wrap stage screens in <StageBackground> (in Christmas, festive snow + lights included;
 * `decorations={false}` turns them off, and live game pages use `decorationsForPhase(phase)` so
 * only the lobby and the podium get them). Holiday art lives in Festive.tsx. See each file's
 * header for usage.
 */
export { StageBackground, decorationsForPhase, type StageBackgroundProps } from './StageBackground.tsx';
export {
  OPTION_STYLES,
  optionStyle,
  CLASSIC_OPTION_STYLES,
  CHRISTMAS_OPTION_STYLES,
  OPTION_STYLES_BY_THEME,
  optionStyleFor,
  useOptionStyles,
  QUESTION_TYPE_LABELS,
  QUESTION_TYPE_HINTS,
  type OptionStyle,
  type OptionLetter,
} from './options.ts';
export {
  // Theme-following answer shape (slot i in the current theme).
  OptionShape,
  THEMED_SHAPES,
  CLASSIC_SHAPES,
  CHRISTMAS_SHAPES,
  SHAPES_BY_THEME,
  shapeFor,
  // Classic set (original artwork).
  ShapeBolt,
  ShapeHexagon,
  ShapeClassicStar,
  ShapeMoon,
  ShapePlus,
  ShapeDrop,
  // Christmas set.
  ShapeStar,
  ShapeTree,
  ShapeBell,
  ShapeSnowflake,
  ShapeGift,
  ShapeBauble,
  type ShapeProps,
  type ShapeComponent,
  type OptionShapeProps,
} from './shapes.tsx';
export {
  Snowfall,
  StringLights,
  HollySprig,
  Twinkle,
  type SnowfallProps,
  type StringLightsProps,
  type HollySprigProps,
  type TwinkleProps,
  type TwinklePose,
} from './Festive.tsx';
// Santa: Rally's cartoon Santa, or (Santa mode) the host's own photo dressed as Santa
// (photo store: client/src/lib/santaPhoto.ts).
export {
  SantaHost,
  SANTA_LINES,
  SANTA_LINE_MS,
  type SantaHostProps,
  type SantaMood,
  type SantaBubbleSide,
  type SantaFallback,
} from './SantaHost.tsx';
export { AnswerTile, type AnswerTileProps, type AnswerTileState } from './AnswerTile.tsx';
export { PhoneAnswerButton, PhoneAnswerGrid, type PhoneAnswerButtonProps, type PhoneAnswerGridProps } from './PhoneAnswerButton.tsx';
export { QuestionStage, type QuestionStageProps } from './QuestionStage.tsx';
// Question image with the per-question framing (stage / phone views, ImageDisplay).
export { QuestionImage, QuestionImageReservedSpace, QuestionImageViewport, type QuestionImageProps, type QuestionImageContext } from './QuestionImage.tsx';
export { TimerRing, TimerBar, type TimerRingProps, type TimerBarProps, type TimerProps } from './TimerRing.tsx';
export { CountdownSplash, type CountdownSplashProps } from './CountdownSplash.tsx';
export { RevealBars, type RevealBarsProps } from './RevealBars.tsx';
export { LeaderboardList, movementOf, IconFlame, StreakBadge, type LeaderboardListProps, type Movement } from './LeaderboardList.tsx';
// Phone feedback after each question: outcome (incl. partial credit), streaks, rank change, chase / lead, encouragement.
export {
  feedbackPhase,
  feedbackSeed,
  pickVariant,
  outcomeOf,
  outcomeSummary,
  streakMessage,
  revealFeedback,
  rankChangeMessage,
  chaseMessage,
  leadMessage,
  encouragementBucket,
  encouragementMessage,
  leaderboardFeedback,
  finishedMessage,
  ENCOURAGEMENTS,
  BADGE_STREAK,
  ON_FIRE_STREAK,
  type FeedbackMessage,
  type FeedbackIcon,
  type FeedbackTone,
  type FeedbackKind,
  type OutcomeSummary,
  type LeaderboardFeedback,
  type EncouragementBucket,
} from './feedback.ts';
export { Podium, podiumSteps, type PodiumProps } from './Podium.tsx';
export { JoinBanner, joinAddress, type JoinBannerProps } from './JoinBanner.tsx';
export { PlayerStatusBar, type PlayerStatusBarProps } from './PlayerStatusBar.tsx';
export {
  ConnectionBanner,
  useConnectionStatus,
  useOnlineStatus,
  type ConnectionBannerProps,
  type ConnectionStatus,
} from './ConnectionBanner.tsx';
export { estimateClockOffset, remainingMs, useCountdown, displaySeconds, type CountdownInput } from './clock.ts';
