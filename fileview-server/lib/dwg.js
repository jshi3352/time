/* AutoCAD DWG 바이너리 → DXF 텍스트 변환
 * 라이브러리: @mlightcad/libredwg-web (GNU LibreDWG의 WebAssembly 빌드)
 * LibreDWG는 R13 ~ R2018(AC1032) DWG 읽기와 DXF 출력을 지원한다.
 * 암호가 걸린 도면 · 손상된 파일 · 지원 범위 밖(아주 오래된/미지원) 도면은 null(오류 코드)을 돌려준다. */
import { LibreDwg } from '@mlightcad/libredwg-web';
import { ConvertError } from './errors.js';

let libPromise = null;
function getLib() {
  if (!libPromise) {
    libPromise = LibreDwg.create().catch((e) => { libPromise = null; throw e; });
  }
  return libPromise;
}
/** 서버 부팅 때 WASM 엔진을 미리 초기화한다.
 * (pdfjs-dist를 먼저 불러온 뒤에 LibreDWG WASM을 새로 만들면 이 환경에서 메모리 오류가 나서
 *  부팅 순서를 고정한다 — server.js가 listen 전에 이 함수를 기다린다.) */
export function warmupDwg() {
  return getLib();
}

const VERSION_LABEL = {
  AC1009: 'R12', AC1012: 'R13', AC1014: 'R14', AC1015: 'AutoCAD 2000', AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007', AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013~2017', AC1032: 'AutoCAD 2018~2020',
};

function sniffDwgVersion(buf) {
  try {
    const head = buf.subarray(0, 6).toString('latin1');
    return /^AC\d{4}$/.test(head) ? head : '';
  } catch (e) { return ''; }
}

function countDxfEntities(dxfText) {
  // ENTITIES 섹션 안의 그룹코드 0(엔티티 시작) 개수를 센다.
  const m = /\r?\n\s*2\r?\nENTITIES\r?\n/.exec(dxfText);
  if (!m) return 0;
  const rest = dxfText.slice(m.index + m[0].length);
  const end = /\r?\n\s*0\r?\nENDSEC\r?\n/.exec(rest);
  const body = end ? rest.slice(0, end.index) : rest;
  const hits = body.match(/\r?\n\s*0\r?\n/g);
  return hits ? hits.length : 0;
}

export async function convertDwgToDxf(buffer, fileName = '') {
  if (!buffer || buffer.length < 32) {
    throw new ConvertError('dwg_empty', '파일이 비어 있어요. AutoCAD(.dwg) 도면 파일인지 확인해 주세요.', 400);
  }
  const ver = sniffDwgVersion(buffer);
  if (!ver) {
    throw new ConvertError('dwg_invalid', '올바른 DWG 도면 파일이 아니에요. 파일 앞부분에 AutoCAD 서명(AC10xx)이 없어요. 확장자만 .dwg인 다른 파일일 수 있어요.', 400);
  }
  if (ver === 'AC1009') {
    throw new ConvertError('dwg_unsupported', 'AutoCAD R12 이하의 아주 오래된 DWG는 자동 변환이 어려워요. 캐드 프로그램에서 DXF로 저장해 열어 주세요.', 422);
  }

  let lib;
  try { lib = await getLib(); }
  catch (e) {
    throw new ConvertError('dwg_engine_failed', '도면 변환 엔진(WASM)을 불러오지 못했어요. 서버를 잠시 뒤 다시 시도해 주세요.', 500);
  }

  let ab;
  try {
    ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  } catch (e) {
    ab = new Uint8Array(buffer).buffer;
  }

  let out = null;
  try {
    out = lib.dwg_write_dxf(ab);
  } catch (e) {
    out = null;
  }
  if (!out || !out.length) {
    throw new ConvertError(
      'dwg_convert_failed',
      `이 DWG 도면을 DXF로 변환하지 못했어요(${VERSION_LABEL[ver] || ver}). 암호가 걸린 도면이거나 손상된 파일, 또는 LibreDWG가 지원하지 않는 구조(일부 최신·3D 전용 객체 등)일 수 있어요. 캐드 프로그램에서 DXF나 PDF로 저장해 열어 주세요.`,
      422
    );
  }
  let dxfText;
  try { dxfText = Buffer.from(out).toString('utf8'); } catch (e) { dxfText = ''; }
  if (!dxfText || dxfText.indexOf('SECTION') < 0) {
    throw new ConvertError('dwg_convert_failed', 'DXF 텍스트를 만들지 못했어요. 캐드 프로그램에서 DXF로 저장해 열어 주세요.', 422);
  }

  const entities = countDxfEntities(dxfText);
  return {
    ok: true,
    format: 'dxf',
    dxf: dxfText,
    meta: {
      sourceFormat: 'dwg',
      sourceVersion: ver,
      sourceVersionLabel: VERSION_LABEL[ver] || ver,
      dxfVersion: (/\$ACADVER\r?\n\s*1\r?\n\s*(\S+)/.exec(dxfText) || [])[1] || '',
      bytes: buffer.length,
      dxfBytes: out.length,
      entities,
      fileName: fileName || '',
      converter: 'LibreDWG WebAssembly',
    },
  };
}
