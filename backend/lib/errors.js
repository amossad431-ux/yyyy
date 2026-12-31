/** An error whose code and params the client translates (keys err.<code> in i18n.js). */
export class AppError extends Error {
  constructor(status, code, params = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.params = params;
  }
}
export const bad = (code, params) => new AppError(400, code, params);
export const notFound = () => new AppError(404, 'not_found');
export const forbidden = () => new AppError(403, 'forbidden');
export const conflict = (code, params) => new AppError(409, code, params);
