// Gera notas curtas da release a partir da seção "Novidades" do README.
import fs from 'node:fs';
const version = process.argv[2] || JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const readme = fs.readFileSync('README.md', 'utf8');
const m = readme.match(new RegExp(`## Novidades da v${version.replace(/\./g, '\\.')}[\\s\\S]*?(?=\\n## |$)`));
let bullets = [];
if (m) bullets = m[0].split('\n').filter(l => l.startsWith('- ')).map(l => {
  let t = l.slice(2).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').split('. ')[0].split(';')[0].replace(/\s*\([^)]*\)\s*$/, '');
  if (t.length > 150) t = t.slice(0, 147).replace(/\s+\S*$/, '') + '…';
  if ((t.match(/\*\*/g) || []).length % 2) t += '**';
  return '- ' + t.replace(/\.*$/, '.');
});
console.log(`![Orion Navegador](https://raw.githubusercontent.com/Munhrar/orion-navegador/main/brand/orion-navegador-icon-512.png)\n`);
console.log(`# Orion Navegador ${version}\n`);
console.log(bullets.length ? bullets.join('\n') : '- Nova versão do Orion Navegador.');
console.log(`\n## Downloads\n- Windows: \`OrionNavegador-Setup-${version}.exe\` ou \`.msi\`\n- Linux: \`OrionNavegador-${version}.AppImage\` ou \`.deb\``);
