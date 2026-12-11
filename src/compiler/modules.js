// L004-modules: the `modules` compile stage. Modules are taken in file-name
// order (module-10.rego before module-2.rego), as OPA sorts them; that order
// decides which definition of a rule comes first.

import { defineStage } from '../core/registry.js';
import { resolveProgram } from './modules/resolve.js';
import { buildTree } from './modules/tree.js';

export { childKeyOf, treeNodeAt } from './modules/tree.js';

function modulesStage(program) {
  const ordered = program.modules
    .map((mod, index) => ({ mod, name: `module-${index}.rego` }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((entry) => entry.mod);
  program.tree = buildTree(ordered);
  resolveProgram(program, ordered);
}

defineStage('modules', modulesStage);
