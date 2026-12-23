// The app's context-menu service as the tests of this plugin have it — a stand-in, not the service. It is written after what the
// installed DSH's context-menu package says of it (`src/client/trigger.ts` for what a gesture on an element makes, and
// `src/client/registry.ts` for how a menu is resolved and an item is run):
//
// - What the app hands a plugin's component as `useContextMenu` is a pair of bindings. Spread over an element with a target, they
//   hand the service the target — as it stands when the gesture is made — on a right-click, at the pointer, and on the menu key or
//   Shift+F10, below the element; they keep whatever handlers the element already had, and make it focusable. A handler that has
//   already dealt with the gesture keeps it.
// - A contribution is registered for one kind of target, under an id unique for that kind, and is taken back by the function
//   registering returns. A menu asks the contributions registered for the kind of its target — in the order of theirs, then by id —
//   for their items. Its `observe` and `resolve` receive the target's value, not the `{ kind, value }` wrapper: the registry
//   calls `contribution.resolve(target.value, signal)`.
// - An item chosen runs its callback once. A callback that refuses makes the service show the item's `failureLabel`; a notice the
//   plugin asks for is shown with whether all went well.

export function createMenuService() {
  const contributions = new Map(), opened = [], chosen = [], notices = [];
  const service = {
    opened, chosen, notices,
    contributions,
    register(contribution) {
      const key = contribution.target + '/' + contribution.id;
      if (contributions.has(key)) throw new Error('Duplicate menu contribution: ' + key);
      contributions.set(key, contribution);
      return () => contributions.delete(key);
    },
    notify(message, success) { notices.push({ message, success }); },
    /** The items a menu for a target shows: those of every contribution registered for the kind of the target, in the service's order. */
    items(target) {
      return [...contributions.values()].filter(contribution => contribution.target === target.kind)
        .sort((one, other) => one.order - other.order || one.id.localeCompare(other.id))
        .flatMap(contribution => contribution.resolve(target.value, new AbortController().signal));
    },
    /** A menu is opened for a target: recorded with where, and holding its items. */
    open(target, point) { const menu = { target, point, items: service.items(target) }; opened.push(menu); return menu; },
    /** An item of an open menu is chosen: its callback is run once, and what it asks the service to say is said. */
    async choose(action) { chosen.push(action.id); try { await action.run(); } catch (error) { service.notify(action.failureLabel ?? 'failed', false); } },
    useContextMenu: () => ({
      getTriggerProps: (target, handlers = {}) => target === undefined ? handlers : {
        ...handlers, tabIndex: handlers.tabIndex ?? 0,
        onContextMenu(event) {
          handlers.onContextMenu?.(event);
          if (event.defaultPrevented) return;
          const captured = typeof target === 'function' ? target() : target;
          event.preventDefault(); event.stopPropagation();
          service.open(captured, { x: event.clientX, y: event.clientY });
        },
        onKeyDown(event) {
          handlers.onKeyDown?.(event);
          if (event.defaultPrevented || event.repeat || !(event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) return;
          event.preventDefault(); event.stopPropagation();
          service.open(typeof target === 'function' ? target() : target, { key: true });
        },
      },
    }),
  };
  return service;
}
