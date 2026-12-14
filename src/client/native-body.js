// The text of an assistant's reply, with its code blocks: drawn by the app's own Markdown when the running DSH gives it, and by
// the plugin's own renderer otherwise.
//
// Why the app's, and only here. The plugin's guide asks a third-party plugin not to load `@deepseek-ai/dsh-client-ui-primitives`
// (it may change without notice, and a component that throws leaves the plugin's place blank), and the plugin keeps to that for
// controls and icons, which it copies. A Markdown document is another matter: syntax highlighting, formulas and tables come with a
// whole pipeline of parsing and rendering that cannot be copied, so the owner chose to use the app's `MarkdownText` for the text of a
// reply and its code blocks, and nowhere else — and to keep the plugin's own renderer as the way out. The plugin's guide, on what
// such a use may rely on: nothing that is not given. So this is what holds here:
//  - The app's components are asked for by name while the page runs (ui-primitives.js), never imported. A DSH whose table has no
//    such module, or whose module lacks either component, draws every reply with the plugin's own renderer, as before.
//  - The app's component is drawn inside a boundary of the plugin's own. When it throws as it is drawn, that reply and every later
//    reply of this page are drawn by the plugin's own renderer, and the app's is not asked for again; the failure is reported once.
//  - What the app's component draws is its own: the plugin gives it words (through `t`), the addresses of the images of a reply, and
//    the paths the conversation reported (src/client/path-mentions.js), and gives it no way to open a path the conversation did not
//    report, nor a file of the workspace through a link in the text.
// The plugin's renderer stays whole for the fallback (native-text-controls.js), and keeps drawing the text of a thought, the output
// of a tool and the preview of a file, whose seats have styles of their own.
import React from 'react';
import {h, ui} from './shared.js';
import {uiPrimitives} from './ui-primitives.js';
import {OutputImage} from './output-image.js';
import {markdownImageAlt, outputImageSource} from './output-image-model.js';
import {PathMention, reportedPath} from './path-mentions.js';

// The address of an image as an absolute URL, as the app's Markdown asks for one: the page's own address is http(s) in a browser
// and the app's own scheme in the desktop app, so the address is resolved against whichever the page has.
function absolute(src) {
  try { return globalThis.location?.href ? new URL(src, globalThis.location.href).href : src; } catch { return src; }
}

/**
 * Makes the body of a reply. `Fallback` is the plugin's own Markdown renderer (`ui.MarkdownText`), `Image` its image (`OutputImage`)
 * and `Mention` its way to a reported path (`PathMention`); `primitives` gives the app's module or null (ui-primitives.js);
 * `report(error)` is told once of the app's component failing to draw.
 */
export function createMarkdownBody(React, {Fallback, Image, Mention, primitives, report = error => console.warn('[dsh-remote-ssh] the app\u2019s Markdown did not draw a reply; the replies of this page are drawn by the plugin\u2019s own renderer from now on.', error)}) {
  // Set when the app's component threw while drawn: from then on this page's replies are not given to it again.
  let givenUp = false;
  // The app's two components, or null: after such a failure, while the table has no such module, or while the module lacks either.
  const appComponents = () => {
    if (givenUp) return null;
    const {MarkdownText, MarkdownDelegateProvider} = primitives() || {};
    const component = value => !!value && (typeof value === 'function' || typeof value === 'object');
    return component(MarkdownText) && typeof MarkdownDelegateProvider === 'function' ? {MarkdownText, MarkdownDelegateProvider} : null;
  };

  // The boundary around the app's component. What it fails to draw is drawn by the plugin's own renderer instead; nothing of the
  // failure reaches the app, which would drop the plugin's whole page for it (guard.js).
  class AppMarkdownBoundary extends React.Component {
    state = {failed: false};
    static getDerivedStateFromError() { return {failed: true}; }
    componentDidCatch(error) { givenUp = true; report(error); }
    render() { return this.state.failed ? this.props.fallback() : this.props.draw(); }
  }

  return function MarkdownBody({text, labels, streaming = false, imageRequest, reported, openFile, t}) {
    // What is said of a reported path that could not be opened: drawn under the reply, as the app's component has no place beside the path.
    const [note, setNote] = React.useState(null);
    // The images of a reply: the address of each is the one the plugin's own image used (`outputImageSource`, with the proof the
    // Host asks for), absolute. The app's component draws the image and its preview itself; the image cannot be dragged out of the
    // page, as the plugin's own image could not.
    const requestKey = imageRequest ? [imageRequest.id, imageRequest.dshSessionId, imageRequest.turnId, imageRequest.generation,
      imageRequest.fromSeq, imageRequest.throughSeq, imageRequest.sourceSessionId].join('\n') : '';
    const images = React.useMemo(() => {
      const resolve = value => { const source = outputImageSource(imageRequest, value); return source ? absolute(source.src) : undefined; };
      return {resolve, fileDrag: {prepare: async () => ({ start: () => false, release() {} }), reportFailure() {}},
        labels: {open: t('acp.previewImage'), loading: t('acp.imagePreviewLoading'), failed: t('acp.imagePreviewUnavailable'),
          dialog: t('acp.imagePreview'), close: t('acp.close')}};
    }, [requestKey, t]);
    // The paths in back ticks that are ways to a file: those the conversation reported, exactly (path-mentions.js). Opening one that
    // lies outside the workspace, or that fails, is said under the reply.
    const mentions = React.useMemo(() => ({resolve(value) {
      const path = reportedPath(value, reported);
      if (path === undefined) return undefined;
      return {label: path, title: path, open: async () => {
        let outcome;
        try { outcome = await openFile(path); } catch (error) { setNote({kind: 'alert', text: t('acp.openOutputFailed') + String(error?.message || error)}); return; }
        if (outcome === 'outside') setNote({kind: 'status', text: t('acp.pathOutsideWorkspace') + t('acp.pathOutsideWorkspaceWhy')});
      }};
    }}), [reported, openFile, t]);
    // The plugin's own renderer, with what it was given before the app's was used.
    const fallback = () => h(Fallback, {text, labels,
      renderImage: (token, index) => h(Image, {key: `${index}:${token.href}`, href: token.href, alt: markdownImageAlt(token), title: token.title, request: imageRequest, t}),
      ...(reported?.size ? {renderCode: (token, index) => {
        const path = reportedPath(token.text, reported);
        return path === undefined ? undefined : h(Mention, {key: index, path, openFile, t});
      }} : {})});
    const app = appComponents();
    if (!app) return fallback();
    return h(React.Fragment, null,
      h(AppMarkdownBoundary, {fallback, draw: () => h(app.MarkdownDelegateProvider, {fileImages: images},
        h(app.MarkdownText, {text, labels, streaming, pathImages: images, fileMentions: mentions}))}),
      note ? h('span', {className: 'rssh-path-mention-note', role: note.kind}, note.text) : null);
  };
}

/** The body of a reply as the conversation page draws it. */
export const MarkdownBody = createMarkdownBody(React, {Fallback: ui.MarkdownText, Image: OutputImage, Mention: PathMention, primitives: uiPrimitives});
