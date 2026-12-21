// MOCK seam fixture — About page credits (E06-S10 owns the licence collection).
// The BSD-3 body text is read from the real vendor file at build time, never retyped here.

export interface Credit {
  name: string;
  role: string;
  licence: string;
  url?: string;
  mock: true;
}

export const credits: Credit[] = [
  { name: 'black_hole_shader', role: 'by Eric Bruneton', licence: 'BSD-3-Clause (full notice below)', mock: true },
  { name: 'Sky map:', role: 'ESA/Gaia/DPAC', licence: 'CC BY-SA 3.0 IGO. Stills derived from the Gaia sky map are shared under CC BY-SA 3.0 IGO.', mock: true },
  { name: 'Syncopate', role: '', licence: 'Apache-2.0', mock: true },
  { name: 'Geist and Geist Mono', role: '', licence: 'SIL OFL 1.1', mock: true },
  { name: 'Lucide icons', role: '', licence: 'ISC', mock: true },
  { name: 'Pagefind', role: '', licence: 'MIT', mock: true },
  { name: 'Rattle', role: '', licence: 'Apache-2.0', mock: true },
];

export const bsd3Path = 'public/vendor/black_hole_shader/LICENSE';
