// TypeScript arm of the html-sink corpus (AN-18 s3). Never imported by the app.
interface Sink {
  innerHTML: string
  outerHTML: string
  textContent: string
}

export function renderFragment(target: Sink, fragment: string): Sink {
  target.innerHTML = fragment // ruleid: bugpilot/javascript/inner-html-assignment
  target.innerHTML = '<p>static heading</p>' // ok: bugpilot/javascript/inner-html-assignment
  target.textContent = fragment // ok: bugpilot/javascript/inner-html-assignment
  return target
}

export function renderBanner(host: HTMLElement, banner: string): void {
  host.innerHTML = banner // ruleid: bugpilot/javascript/inner-html-assignment
  host.outerHTML = `<section>${banner}</section>` // ruleid: bugpilot/javascript/inner-html-assignment
  host.innerHTML = '<hr>' + '<br>' // ok: bugpilot/javascript/inner-html-assignment
}
