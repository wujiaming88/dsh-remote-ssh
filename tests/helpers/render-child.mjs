// The tests that draw a page or start the installed runtime run once more in the DSH's own Electron, named by
// DSH_NODE_EXECUTABLE: such a file asks for itself as a child, and the child — being Electron — takes the other branch
// of its `if (installed)`. Named a plain node instead, the child takes the same branch as its parent and asks for a child
// of its own, without end: on 2026-12-17 four such files filled the owner's machine with some 2,600 processes. So the
// parent marks the environment of the child it asks for, and a marked child that is not the DSH's Electron stops at
// once, saying why, instead of asking for another.

/** The mark a file puts on the environment of the child it asks for. */
const MARK = 'DSH_TEST_CHILD';

/** The environment of that child: the app's Node (ELECTRON_RUN_AS_NODE), no test-runner context, and the mark. */
export function markRenderChild(env) {
  env.ELECTRON_RUN_AS_NODE = '1';
  delete env.NODE_TEST_CONTEXT;
  env[MARK] = '1';
  return env;
}

/** For the top of every such file: a child that is not the DSH's Electron stops here, instead of asking for another. */
export function stopUnlessElectron(file) {
  if (process.env[MARK] && !process.versions.electron) {
    throw new Error(`${file} was asked for as the child of a test, but DSH_NODE_EXECUTABLE did not name the DSH's Electron, so this file would run in circles. Name the DSH's own Electron (its "DeepSeek Harness" executable) in DSH_NODE_EXECUTABLE.`);
  }
}
