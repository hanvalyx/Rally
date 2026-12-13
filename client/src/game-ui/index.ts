/**
 * Rally game visual primitives (pure presentational, typed with shared/types.ts).
 * Wrap stage screens in <StageBackground>. See each file's header for usage.
 */
export { StageBackground, type StageBackgroundProps } from './StageBackground.tsx';
export {
  OPTION_STYLES,
  optionStyle,
  QUESTION_TYPE_LABELS,
  QUESTION_TYPE_HINTS,
  type OptionStyle,
  type OptionLetter,
} from './options.ts';
export { ShapeBolt, ShapeHexagon, ShapeStar, ShapeMoon, ShapePlus, ShapeDrop, type ShapeProps } from './shapes.tsx';
export { AnswerTile, type AnswerTileProps, type AnswerTileState } from './AnswerTile.tsx';
export { PhoneAnswerButton, PhoneAnswerGrid, type PhoneAnswerButtonProps, type PhoneAnswerGridProps } from './PhoneAnswerButton.tsx';
export { QuestionStage, type QuestionStageProps } from './QuestionStage.tsx';
export { TimerRing, TimerBar, type TimerRingProps, type TimerBarProps, type TimerProps } from './TimerRing.tsx';
export { CountdownSplash, type CountdownSplashProps } from './CountdownSplash.tsx';
export { RevealBars, type RevealBarsProps } from './RevealBars.tsx';
export { LeaderboardList, movementOf, type LeaderboardListProps, type Movement } from './LeaderboardList.tsx';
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
