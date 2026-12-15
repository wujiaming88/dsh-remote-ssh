// Local source adaptation of DeepSeek Harness UI primitives.
// Checkbox, StateDot, Input, Button, Tag and Switch follow the source of DSH 0.3.0-rc.1, dsh-client-ui-primitives/src/client/:
// Checkbox.tsx (SHA-256 ac55fec37197c0cf7a2eb503f5c00381246fba326148cd507e64de1b8a402ada) with
// Checkbox.module.css (b85b5b4febcd39d62183af69063edce0f0342c13bd1855b136d9d796c057312c);
// Switch.tsx (aba5d3768581ddb095c46067ee413b7db08c292e8c7a82568f9c50ce4f9626ac) with Switch.module.css
// (74229d867e805e0bb52e921bce35049e94b34a3ebb8997aaf2de9e6a1fcd456b), copied in 3.0.0-rc.151 for the settings' two boolean rows;
// StateDot.tsx (763299e4317dfa2794b15f934df35a123c8184136007da4c04bdb2a586cf3c70) with StateDot.module.css
// (7c2ad14096b4ecf9792d831c570d3e195e998b3c3e9738315952933688a2a029), ongoingLoaderClock.ts
// (38d9a7bc20ee589120118f4df656d348efffdfa62f6de1a501b14b74537e7b2f) and useOngoingLoaderClock.ts
// (8f31ff72a30052e3bd8df651ea9f25aeb7898bbab1cee80c4f387dd08e5e9e52), the last copied whole into
// ongoing-loader-clock.js; Input.tsx (f418f7ea495f16c5c656e87f61c27d262f86f39e8bf14c33b8eeccfb41492b67) with
// Input.module.css (9e720c81ec2956e847d663656a78c882b72987bd001140e5656117bcd14a5727); Button.tsx
// (b7fa58fb0b88be96d93144be9f2a25b3487d9ef49afe991d1f6073c8a814f46f) with Button.module.css
// (90183bb1a427e52cecbf08981e51177f12b3a97d61bb5f50446be49c1975ed3d); Tag.tsx
// (2f4845c6b5c7d6f06304de6b972127692a909c775bae72c14799acfd2dc56289) with Tag.module.css
// (ac135f028674d5bce37a2617902c86d5934b299742536056a2abc5e99583764e).
// Of the app's Button the plugin keeps its own default variant (outline, where the app's is ghost: the plugin's
// call sites name their variant), and its loading and block props, which the app's has not. Of the app's Tag it takes
// the app's default tone (outline); the plugin's two tags that name none are neutral facts and say so.
// Before 3.0.0-rc.145 these copies were read from the DSH 0.2.2-rc.5 published bundle, where their symbols were:
// Original symbols: Button Pi, Input DH, Checkbox cb, Tag Ep, StateDot zd.
// This is copied implementation, NOT a runtime import or an official native slot.
// Adaptations: plugin-prefixed classes, and the loader's own property and attribute under the plugin's
// names; legacy outline/neutral defaults; loading, block, input error, label/title and event
// pass-through contracts. Input retains the original wrapper/icon/input structure; className styles
// its wrapper. StateDot keeps the plugin's `label` (a role=img name); the app's dot is always aria-hidden.

import {NativeIcon} from './native-icons.js';
import {OngoingLoaderClock} from './ongoing-loader-clock.js';

const join = (...values) => values.filter(Boolean).join(' ');

export function buttonControlProps({variant = 'outline', size = 'md', loading = false,
  disabled = false, block, iconOnly, className, style, icon, children, ...props}) {
  return {...props, type: props.type || 'button',
    className: join('rssh-native-button', `rssh-native-button-${variant}`, `rssh-native-button-${size}`, className),
    disabled: !!(disabled || loading), 'aria-busy': loading ? true : props['aria-busy'],
    'data-variant': variant, 'data-size': size,
    style: block ? {width: '100%', ...style} : style};
}

export function inputControlProps({icon, prefix, suffix, className, error, size, ...props}) {
  return {...props, type: props.type || 'text', className: 'rssh-native-input',
    size: typeof size === 'number' ? size : undefined,
    'aria-invalid': error ? true : props['aria-invalid']};
}

export function stateDotSize(state, size) {
  return size ?? (state === 'ongoing' ? 14 : 10);
}

export function createNativeControls(React) {
  const h = React.createElement;

  // useOngoingLoaderClock.ts: keep one loader's CSS animations aligned for the lifetime of its root.
  function useOngoingLoaderClock(root) {
    React.useLayoutEffect(() => {
      const element = root.current;
      /* v8 ignore next -- the ref is attached before layout effects run. */
      if (element === null) return;
      const clock = new OngoingLoaderClock(element);
      clock.start();
      return () => { clock.stop(); };
    }, [root]);
  }

  // The ongoing loader of StateDot.tsx (OngoingLoader): a static track behind one arc that turns
  // once per 1.5 seconds while both of its ends breathe, as CSS transforms on spans. The three
  // animations share the phase the clock writes.
  function OngoingLoader({edge, className, style, accessible, title}) {
    const root = React.useRef(null);
    useOngoingLoaderClock(root);
    // The loader's stroke and its inset keep the spinner SVG's 24-unit proportions, where the
    // stroke is 2 and the ring's outer edge 10.5.
    const spinnerStyle = {width: edge, height: edge,
      '--rssh-state-dot-stroke': `${edge / 12}px`, '--rssh-state-dot-inset': `${edge / 16}px`, ...style};
    return h('span', {...accessible, ref: root, title, className: join('rssh-native-spinner', className),
      'data-state': 'ongoing', style: spinnerStyle},
      h('span', {className: 'rssh-native-spinner-track'}),
      h('span', {className: 'rssh-native-spinner-rotor'},
        h('span', {className: 'rssh-native-spinner-clip', 'data-side': 'left'}, h('span', {className: 'rssh-native-spinner-arc'})),
        h('span', {className: 'rssh-native-spinner-clip', 'data-side': 'right'}, h('span', {className: 'rssh-native-spinner-arc'}))));
  }

  const Button = React.forwardRef(function Button(props, ref) {
    const icon = props.loading ? h(StateDot, {state: 'ongoing'}) : props.icon;
    return h('button', {...buttonControlProps(props), ref},
      icon != null ? h('span', {className: 'rssh-native-button-icon'}, icon) : null, props.children);
  });
  const Input = React.forwardRef(function Input(props, ref) {
    const icon = props.icon ?? props.prefix;
    return h('span', {className: join('rssh-native-input-wrap', props.className)},
      icon != null ? h('span', {className: 'rssh-native-input-icon'}, icon) : null,
      h('input', {...inputControlProps(props), ref}),
      props.suffix != null ? h('span', {className: 'rssh-native-input-icon'}, props.suffix) : null);
  });
  // No standalone Select primitive is published in this baseline. Adapt Input's
  // copied shell, retaining native HTML select semantics and real change events.
  const SelectField = React.forwardRef(function SelectField({className, children, ...props}, ref) {
    return h('span', {className: join('rssh-native-input-wrap rssh-native-select-wrap', className)},
      h('select', {...props, ref, className: 'rssh-native-input rssh-native-select',
        style: {cursor: props.disabled ? 'default' : 'pointer', ...props.style}}, children),
      h('span', {className: 'rssh-native-input-icon rssh-native-select-chevron'},
        h(NativeIcon, {name: 'chevron-down', size: 14})));
  });
  function Checkbox({checked, onChange, label, children, disabled = false, title,
    className, style, modalAutofocus = false, indeterminate = false, ...props}) {
    return h('label', {className: join('rssh-native-checkbox', className), title, style},
      // The control draws its own check and dash beside the native input (Checkbox.tsx); the
      // input keeps the keyboard, form and assistive semantics.
      h('span', {className: 'rssh-native-control'},
        h('input', {...props, type: 'checkbox', checked, disabled,
          ref: element => { if (element !== null) element.indeterminate = indeterminate; },
          'data-modal-autofocus': modalAutofocus || props['data-modal-autofocus'] || undefined,
          onChange: event => onChange?.(event.target.checked)}),
        h('span', {className: 'rssh-native-mark', 'aria-hidden': 'true'}, h(NativeIcon, {name: 'check-outline', size: 12})),
        h('span', {className: 'rssh-native-dash', 'aria-hidden': 'true'})),
      h('span', null, label == null ? children : label));
  }
  // Switch.tsx: a two-state toggle as one button with role=switch; `label` is required, so no render site ships it without a name. The on/off
  // look keys off aria-checked (Switch.module.css), so what is drawn cannot disagree with what assistive technology reads.
  function Switch({checked, onChange, label, disabled = false, title, className, autoFocus, describedBy}) {
    return h('button', {type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, 'aria-describedby': describedBy, title,
      disabled, autoFocus, className: join('rssh-native-switch', className), onClick: () => { onChange(!checked); }},
      h('span', {className: 'rssh-native-switch-thumb'}));
  }
  function Tag({tone = 'outline', className, children, ...props}) {
    return h('span', {...props, className: join('rssh-native-tag', className), 'data-tone': tone}, children);
  }
  function StateDot({state = 'idle', size, className, style, label, title, appearance = 'dot'}) {
    const pixels = stateDotSize(state, size);
    const accessible = {'aria-hidden': label ? undefined : true, 'aria-label': label,
      role: label ? 'img' : undefined};
    if (state === 'ongoing') return h(OngoingLoader, {edge: pixels, className, style, accessible, title});
    // Existing plugin callsites use dot appearance. The copied step shell is also
    // supported; the completed step uses the native check geometry below.
    return h('span', {...accessible, title,
      className: join(appearance === 'step' ? 'rssh-native-step' : 'rssh-native-dot', className),
      'data-state': state, style: {width: pixels, height: pixels, ...style}},
      appearance === 'step' && state === 'done' ? h(NativeIcon, {name: 'check', size: pixels - 2}) : null);
  }
  return {Button, Input, SelectField, Checkbox, Tag, StateDot, Switch};
}
