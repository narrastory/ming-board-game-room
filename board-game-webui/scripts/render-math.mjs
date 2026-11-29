import { mkdirSync, writeFileSync } from 'node:fs';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';

const formulas = {
  "en": [
    "y = \\mathrm{ReLU}\\big(\\mathrm{GN}(W_1 * x)\\big) + \\mathrm{Linear}\\big([\\,\\overline{y},\\ \\max y\\,]\\big),\\\\ x' = \\mathrm{ReLU}\\big(x + \\mathrm{GN}(W_2 * y)\\big)",
    "y^{(d)}_{\\ell,\\,i} = \\sum_{j=1}^{8} M^{(d,g)}_{ij}\\; x_{\\ell,\\,j},\\\\ x' = x + \\mathrm{Conv}_{1\\times1}\\Big(\\mathrm{GELU}\\big[\\,y^{(\\text{row})}, y^{(\\text{col})}, y^{(\\diagup)}, y^{(\\diagdown)}\\big]\\Big)",
    "\\mathrm{Attn}(Q,K,V) = \\mathrm{softmax}\\!\\left(\\frac{QK^{\\top}}{\\sqrt{d}} + B_{c(i,j)}\\right)V",
    "\\text{Win rate} = P(\\text{win}) + \\tfrac{1}{2}\\,P(\\text{draw})"
  ],
  "zh": [
    "y = \\mathrm{ReLU}\\big(\\mathrm{GN}(W_1 * x)\\big) + \\mathrm{Linear}\\big([\\,\\overline{y},\\ \\max y\\,]\\big),\\\\ x' = \\mathrm{ReLU}\\big(x + \\mathrm{GN}(W_2 * y)\\big)",
    "y^{(d)}_{\\ell,\\,i} = \\sum_{j=1}^{8} M^{(d,g)}_{ij}\\; x_{\\ell,\\,j},\\\\ x' = x + \\mathrm{Conv}_{1\\times1}\\Big(\\mathrm{GELU}\\big[\\,y^{(\\text{行})}, y^{(\\text{列})}, y^{(\\diagup)}, y^{(\\diagdown)}\\big]\\Big)",
    "\\mathrm{Attn}(Q,K,V) = \\mathrm{softmax}\\!\\left(\\frac{QK^{\\top}}{\\sqrt{d}} + B_{c(i,j)}\\right)V",
    "\\text{胜率} = P(\\text{胜}) + \\tfrac{1}{2}\\,P(\\text{和})"
  ]
};
const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const math = mathjax.document('', { InputJax: new TeX({ packages: AllPackages }), OutputJax: new SVG({ fontCache: 'local' }) });

function render(source) {
  const lines = source.includes('\\\\');
  const input = lines ? '\\begin{gathered}' + source + '\\end{gathered}' : source;
  const wrap = math.convert(input, { display: true });
  const svg = adaptor.outerHTML(adaptor.firstChild(wrap));
  if (svg.includes('data-mjx-error')) throw new Error('Could not render ' + source + '\n' + svg);
  return svg;
}

const rendered = Object.fromEntries(Object.entries(formulas).map(([language, items]) => [language, items.map(render)]));
const directory = new URL('../src/generated/', import.meta.url);
mkdirSync(directory, { recursive: true });
writeFileSync(new URL('math.ts', directory), 'export const equations = ' + JSON.stringify(rendered, null, 2) + ';\n');
