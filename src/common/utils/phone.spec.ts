import { normalizePhone } from './phone';

describe('normalizePhone', () => {
  it.each(['03001234567', '+92 300 1234567', '00923001234567'])(
    'normalizes %s',
    (input) => {
      expect(normalizePhone(input)).toBe('+923001234567');
    },
  );

  it('rejects an invalid phone number', () => {
    expect(() => normalizePhone('123')).toThrow();
  });
});
