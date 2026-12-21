/* 변환 API 공통 오류 — HTTP 상태 코드와 한국어 안내 문구를 함께 담는다. */
export class ConvertError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = 'ConvertError';
    this.code = code;
    this.status = status;
  }
}
