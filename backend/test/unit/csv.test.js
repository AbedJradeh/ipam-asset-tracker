import { describe, it, expect } from 'vitest';
import { parseCsv, csvCell, toCsv } from '../../src/lib/csv.js';
import { parseAssetCsv } from '../../src/routes/assetImport.js';

describe('csv', () => {
  it('parses RFC 4180: BOM, quotes, escaped quotes, CRLF and embedded newlines', () => {
    expect(parseCsv('\ufeffa,b\r\n"x, y","he said ""hi"""\n"multi\nline",\n\n')).toEqual([
      ['a', 'b'], ['x, y', 'he said "hi"'], ['multi\nline', ''],
    ]);
  });
  it('rejects an unterminated quote with 400', () => {
    expect(() => parseCsv('a\n"open')).toThrow(expect.objectContaining({ status: 400 }));
  });
  it('defuses spreadsheet formulas and quotes only when needed', () => {
    expect(['=1+1', '+x', '-x', '@SUM(A1)', '\tx', 'ok', null, 'a,b', 'q"q'].map(csvCell))
      .toEqual(["'=1+1", "'+x", "'-x", "'@SUM(A1)", "'\tx", 'ok', '', '"a,b"', '"q""q"']);
  });
  it('round-trips through toCsv -> parseCsv', () => {
    const rows = [{ a: 'x\ny', b: 'p,q' }, { a: null, b: '"' }];
    expect(parseCsv(toCsv(['a', 'b'], rows))).toEqual([['a', 'b'], ['x\ny', 'p,q'], ['', '"']]);
  });
});

describe('parseAssetCsv', () => {
  const sites = new Map([['HQ', 1]]);
  const head = 'asset_tag,type,vendor,model,site_code,hostname';
  it('maps site_code, normalises the tag and turns empty nullable cells into null', () => {
    const { records, errors } = parseAssetCsv(`${head}\nhq-sw-9,switch,MikroTik,CRS326,hq,\n`, sites);
    expect(errors).toEqual([]);
    expect(records).toEqual([{ asset_tag: 'HQ-SW-9', type: 'switch', vendor: 'MikroTik', model: 'CRS326', site_id: 1, hostname: null }]);
  });
  it('reports every bad row with its file line, including duplicates and unknown sites', () => {
    const { errors } = parseAssetCsv(`${head}\nA-1,switch,V,M,HQ,h\nA-1,switch,V,M,HQ,h\nB-1,toaster,V,M,HQ,h\nC-1,switch,V,M,NOPE,h\nD-1,switch\n`, sites);
    expect(errors.map((e) => e.row)).toEqual([3, 4, 5, 6]);
    expect(errors[0].error).toMatch(/repeats row 2/);
    expect(errors[1].error).toMatch(/^type:/);
    expect(errors[2].error).toMatch(/unknown site_code/);
  });
  it('rejects unknown, missing and duplicate header columns', () => {
    expect(() => parseAssetCsv('asset_tag,type,vendor,model,site_code,colour\n', sites)).toThrow(/unknown column/);
    expect(() => parseAssetCsv('asset_tag,type\n', sites)).toThrow(/missing required/);
    expect(() => parseAssetCsv(`${head},hostname\n`, sites)).toThrow(/duplicate column/);
  });
});
