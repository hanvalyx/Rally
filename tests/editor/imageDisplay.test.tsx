/**
 * Image framing in the editor (enhancement 3): editor-model helpers, the drag maths of the
 * "Adjust image" dialog, and server renders of the dialog body and the image field — in both themes.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { ReactNode } from 'react';
import { DEFAULT_IMAGE_DISPLAY, type ImageDisplay } from '../../shared/imageDisplay.ts';
import type { Question } from '../../shared/types.ts';
import { defaultQuestionFields } from '../../shared/validation.ts';
import { setThemePreference } from '../../client/src/lib/theme.tsx';
import { AuthProvider } from '../../client/src/lib/auth.tsx';
import { ToastProvider } from '../../client/src/ui/index.ts';
import {
  contentOf,
  describeImageDisplay,
  normalizeImageDisplay,
  sameImageDisplay,
  toPublicQuestion,
} from '../../client/src/pages/editor/editorModel.ts';
import { canReposition, dragFocus, focusPercentPerPixel, ImageDisplayEditor } from '../../client/src/pages/editor/components/ImageDisplayDialog.tsx';
import { QuestionEditor } from '../../client/src/pages/editor/components/QuestionEditor.tsx';
import type { QuestionView } from '../../client/src/pages/editor/syncEngine.ts';

const KEY = 'abcdefghijklmnopqrstuv.png';
const FRAMED: ImageDisplay = {
  stage: { fit: 'cover', zoom: 1.5, x: 30, y: 70, size: 'large' },
  phone: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'small', show: false },
};

function question(extra: Partial<Question> = {}): Question {
  const q: Question = {
    id: 'q1-xxxxxxxx',
    ...defaultQuestionFields('single'),
    imageDisplay: null,
    prompt: 'Which planet has the most moons?',
    imageKey: KEY,
    imageAlt: 'Saturn',
    revision: 3,
    position: 0,
    updatedAt: 0,
    updatedBy: null,
    ...extra,
  };
  q.options = q.options.map((o, i) => ({ ...o, text: ['Saturn', 'Jupiter', 'Uranus', 'Neptune'][i], isCorrect: i === 0 }));
  return q;
}

const strip = (s: string) => s.replace(/<!-- -->/g, '').replace(/<link rel="preload"[^>]*\/>/g, '');

function inRouter(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/'] });
  return strip(
    renderToString(
      <AuthProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </AuthProvider>,
    ),
  );
}

afterAll(() => setThemePreference('classic'));

describe('editor model', () => {
  it('contentOf carries a copy of the framing; toPublicQuestion sends null for the original look or without a picture', () => {
    const q = question({ imageDisplay: FRAMED });
    const c = contentOf(q);
    expect(c.imageDisplay).toEqual(FRAMED);
    expect(c.imageDisplay).not.toBe(q.imageDisplay);
    expect(c.imageDisplay!.stage).not.toBe(q.imageDisplay!.stage);
    expect(contentOf(question()).imageDisplay).toBeNull();
    expect(toPublicQuestion(q.id, c, 0, 1).imageDisplay).toEqual(FRAMED);
    expect(toPublicQuestion(q.id, { ...c, imageDisplay: DEFAULT_IMAGE_DISPLAY }, 0, 1).imageDisplay).toBeNull();
    expect(toPublicQuestion(q.id, { ...c, imageKey: null }, 0, 1).imageDisplay).toBeNull();
  });

  it('normalize / compare / describe', () => {
    expect(normalizeImageDisplay(DEFAULT_IMAGE_DISPLAY)).toBeNull();
    expect(normalizeImageDisplay(undefined)).toBeNull();
    expect(normalizeImageDisplay({ ...FRAMED, stage: { ...FRAMED.stage, zoom: 7 } })!.stage.zoom).toBe(3);
    expect(sameImageDisplay(null, DEFAULT_IMAGE_DISPLAY)).toBe(true);
    expect(sameImageDisplay(undefined, null)).toBe(true);
    expect(sameImageDisplay(FRAMED, { ...FRAMED, phone: { ...FRAMED.phone } })).toBe(true);
    expect(sameImageDisplay(FRAMED, null)).toBe(false);
    expect(describeImageDisplay(null)).toBe('Original framing');
    expect(describeImageDisplay(FRAMED)).toBe('Big screen: fill, 1.5× zoom, large, moved (30% across, 70% down) · Phones: hidden');
    expect(describeImageDisplay({ ...DEFAULT_IMAGE_DISPLAY, phone: { ...DEFAULT_IMAGE_DISPLAY.phone, size: 'large' } })).toBe('Big screen: original · Phones: large');
  });
});

describe('drag maths', () => {
  it('only Fill or zoom can be repositioned', () => {
    expect(canReposition({ fit: 'contain', zoom: 1 })).toBe(false);
    expect(canReposition({ fit: 'contain', zoom: 1.05 })).toBe(true);
    expect(canReposition({ fit: 'cover', zoom: 1 })).toBe(true);
  });

  it('Fill: the picture follows the pointer across its overflow', () => {
    // A 2:1 picture filling a 16:9 box (160×90): scaled to 180×90, 20px of horizontal overflow.
    const per = focusPercentPerPixel({ boxW: 160, boxH: 90, natW: 2000, natH: 1000, fit: 'cover', zoom: 1 });
    expect(per.x).toBeCloseTo(100 / 20);
    expect(per.y).toBe(0); // nothing to reveal vertically
    // Dragging the picture 10px right reveals its left side: the focus point moves halfway left.
    expect(dragFocus({ x: 50, y: 50 }, { dx: 10, dy: 30 }, per)).toEqual({ x: 0, y: 50 });
    expect(dragFocus({ x: 50, y: 50 }, { dx: -4, dy: 0 }, per)).toEqual({ x: 70, y: 50 });
  });

  it('zoom: travel grows with the zoom; Fit at 1× cannot move', () => {
    const z2 = focusPercentPerPixel({ boxW: 200, boxH: 100, natW: 400, natH: 200, fit: 'contain', zoom: 2 });
    expect(z2).toEqual({ x: 100 / 200, y: 100 / 100 });
    expect(focusPercentPerPixel({ boxW: 200, boxH: 100, natW: 400, natH: 200, fit: 'contain', zoom: 1 })).toEqual({ x: 0, y: 0 });
    // Fill + zoom: overflow is scaled by the zoom, plus the zoomed-in margin.
    const both = focusPercentPerPixel({ boxW: 160, boxH: 90, natW: 2000, natH: 1000, fit: 'cover', zoom: 2 });
    expect(both.x).toBeCloseTo(100 / (2 * 20 + 160));
    expect(both.y).toBeCloseTo(100 / 90);
    // Results are clamped to 0–100.
    expect(dragFocus({ x: 95, y: 5 }, { dx: -1000, dy: 1000 }, both)).toEqual({ x: 100, y: 0 });
  });
});

describe('Adjust image dialog body', () => {
  for (const theme of ['classic', 'christmas'] as const) {
    it(`Big screen tab renders the live preview and every control (${theme})`, () => {
      setThemePreference(theme);
      const q = question();
      const html = strip(
        renderToString(
          <ImageDisplayEditor
            questionId={q.id}
            content={contentOf(q)}
            index={0}
            total={5}
            draft={FRAMED}
            onChange={() => undefined}
            tab="stage"
            onTabChange={() => undefined}
          />,
        ),
      );
      for (const text of ['Big screen', 'Phones', 'Fit', 'Whole picture', 'Fill the frame', 'Size', 'Extra large', 'Zoom', '1.5×', 'Focus point', 'Across', 'Down', 'Reset to original', 'Custom']) {
        expect(html, text).toContain(text);
      }
      expect(html).toContain('role="tablist"');
      expect(html).toContain('type="range"');
      expect(html).toContain('Which planet has the most moons?'); // the real QuestionStage
      expect(html).toContain('data-image-frame="stage"');
      expect(html).toContain('object-position:30% 70%');
      expect(html).toContain('inert=""'); // the preview never takes focus
      expect(html).toContain('Drag the picture to move it');
      // Sizes are measured for a 1080p screen, not the author's window.
      expect(html).toMatch(/height:max\(clamp\(10rem, 345\.6px, 26rem\)/);
    });
  }

  it('Phones tab: Show on phones switch; hidden pictures disable the framing controls', () => {
    const q = question();
    const render = (draft: ImageDisplay) =>
      strip(
        renderToString(
          <ImageDisplayEditor questionId={q.id} content={contentOf(q)} index={0} total={5} draft={draft} onChange={() => undefined} tab="phone" onTabChange={() => undefined} />,
        ),
      );
    const hidden = render(FRAMED);
    expect(hidden).toContain('Show on phones');
    expect(hidden).toContain('role="switch" aria-checked="false"');
    expect(hidden).toContain('Players see the question and answers only');
    expect(hidden).toMatch(/<fieldset disabled=""/);
    expect(hidden).not.toContain('data-image-frame="phone"');

    const shown = render({ ...DEFAULT_IMAGE_DISPLAY, phone: { fit: 'cover', zoom: 1, x: 50, y: 10, size: 'large', show: true } });
    expect(shown).toContain('role="switch" aria-checked="true"');
    expect(shown).toContain('data-image-frame="phone"');
    expect(shown).toContain('object-position:50% 10%');

    // The original look: no "Custom" badge, reset disabled, nothing to drag.
    const original = render(DEFAULT_IMAGE_DISPLAY);
    expect(original).not.toContain('Custom');
    expect(original).toContain('max-h-28 self-center rounded-xl object-contain');
    expect(original).toContain('Zoom in or choose “Fill the frame” to move the picture.');
  });

  it('small screens: the live preview stays pinned above the controls and is capped to the screen height', () => {
    const q = question();
    const render = (tab: 'stage' | 'phone', draft: ImageDisplay) =>
      strip(
        renderToString(
          <ImageDisplayEditor questionId={q.id} content={contentOf(q)} index={0} total={5} draft={draft} onChange={() => undefined} tab={tab} onTabChange={() => undefined} />,
        ),
      );
    const pinned = 'max-lg:sticky max-lg:-top-3 max-lg:z-10 max-lg:-mt-3 max-lg:bg-surface max-lg:pt-3 max-lg:pb-3';
    const shownPhone: ImageDisplay = { ...DEFAULT_IMAGE_DISPLAY, phone: { fit: 'cover', zoom: 1.5, x: 50, y: 10, size: 'large', show: true } };
    for (const [tab, html] of [
      ['stage', render('stage', FRAMED)],
      ['phone', render('phone', shownPhone)],
    ] as const) {
      // A flex column below lg (a grid item could only stick within its own row), a grid from lg.
      expect(html, tab).toContain('class="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_19rem]"');
      // The preview column dissolves below lg so its preview sticks across the whole panel.
      expect(html, tab).toMatch(/class="flex min-w-0 flex-col gap-2 max-lg:contents[^"]*"/);
      expect(html, tab).toContain(pinned);
      // The preview (with its drag surface) comes before every control.
      expect(html.indexOf(pinned), tab).toBeLessThan(html.indexOf('Fit</legend>'));
      expect(html.indexOf('data-image-frame'), tab).toBeLessThan(html.indexOf('Fit</legend>'));
    }
    const stage = render('stage', FRAMED);
    // 16:9 preview capped at 36dvh tall; the long note goes below the controls on small screens.
    expect(stage).toContain('mx-auto w-full max-lg:max-w-[64dvh]');
    expect(stage).toMatch(/<p class="text-sm text-ink-muted max-lg:order-last">Shown on a 1080p screen\./);
    // The phone preview (320×658) is capped at ≈36dvh tall too, and keeps its size from lg.
    expect(render('phone', shownPhone)).toContain('w-full max-w-[min(13rem,17.5dvh)] sm:max-w-[min(15rem,17.5dvh)] lg:max-w-[15rem]');
  });
});

describe('question image field', () => {
  const view = (q: Question): QuestionView => ({
    id: q.id,
    server: q,
    local: contentOf(q),
    dirty: false,
    saving: false,
    retrying: false,
    error: null,
    conflict: null,
    remoteChangeBy: null,
    updatedBy: null,
  });
  const editor = (q: Question) =>
    inRouter(
      <QuestionEditor
        quizId="quiz1"
        view={view(q)}
        index={0}
        total={1}
        onEdit={() => undefined}
        onSaveNow={() => undefined}
        onRetry={() => undefined}
        revealIssues={false}
        focusRequest={null}
        others={[]}
      />,
    );

  it('offers "Adjust image" with a summary while a picture is set', () => {
    const html = editor(question({ imageDisplay: FRAMED }));
    expect(html).toContain('Adjust image');
    expect(html).toContain('Big screen: fill, 1.5× zoom, large');
    expect(editor(question())).toContain('Original framing');
  });

  it('no picture, no button', () => {
    expect(editor(question({ imageKey: null, imageAlt: '' }))).not.toContain('Adjust image');
  });
});
