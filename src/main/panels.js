'use strict';
// Painéis Orion da barra lateral. Fora por decisão do Daniel: Player/vídeo e Orion Email (em produção com a Freya, nem reservado).
// kind: 'file' (embutido), 'url' (serviço local), 'reserved' (sem código aqui).
const PANELS = [
  { id: 'merlin', name: 'Merlin Driver', kind: 'url', url: 'http://127.0.0.1:8973/',
    note: 'Painel web local do Merlin (app precisa estar aberto; pede o token dele).' },
  { id: 'pdf', name: 'Orion PDF Edit', kind: 'reserved',
    note: 'Reservado: sem código disponível neste workspace.' },
  { id: 'curriculos', name: 'Criador de Currículos', kind: 'reserved',
    note: 'Reservado: sem código disponível neste workspace.' },
];
module.exports = { PANELS };
