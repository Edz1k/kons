import { describe, expect, it } from 'vitest'
import { sanitizeHtml } from '~/utils/safeHtml'

describe('очистка описаний товаров', () => {
  it('обычную разметку оставляет', () => {
    expect(sanitizeHtml('<p>Цвет: <b>белый</b></p><ul><li>5 < 6</li></ul>')).toBe('<p>Цвет: <b>белый</b></p><ul><li>5 < 6</li></ul>')
  })

  it('убирает атрибуты и неизвестные теги, текст сохраняет', () => {
    expect(sanitizeHtml('<p style="color:red" onclick="x()">Текст <font size="3">крупно</font></p>')).toBe('<p>Текст крупно</p>')
  })

  it('вырезает скрипты, iframe и обработчики событий', () => {
    const out = sanitizeHtml('a<script>alert(1)</script>b<iframe src="//evil"></iframe>c<img src=x onerror=alert(1)>d<svg onload=alert(1)><circle/></svg>e')
    expect(out).toBe('abcde')
    expect(out).not.toMatch(/script|onerror|onload|iframe/i)
  })

  it('ссылки — только http(s) и mailto', () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitizeHtml('<a href="jav&#x61;script:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitizeHtml('<a href=" java\tscript:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitizeHtml('<a href="https://brillex.kz/?a=1&b=2" onclick="x">x</a>'))
      .toBe('<a href="https://brillex.kz/?a=1&amp;b=2" target="_blank" rel="nofollow noopener noreferrer">x</a>')
  })

  it('незакрытый тег показывает как текст, а не как HTML', () => {
    expect(sanitizeHtml('x<img src=x onerror=alert(1)')).toBe('x&lt;img src=x onerror=alert(1)')
    expect(sanitizeHtml('<!-- <script>alert(1)</script> -->ok')).toBe('ok')
  })

  it('пустое — пустая строка', () => {
    expect(sanitizeHtml(undefined)).toBe('')
  })
})
