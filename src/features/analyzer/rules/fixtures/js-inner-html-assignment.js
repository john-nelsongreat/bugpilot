// Fixture corpus for the html-sink rule (AN-18 s3). Never imported by the app.
export function renderFragment(target, fragment) {
  target.innerHTML = fragment // ruleid: bugpilot/javascript/inner-html-assignment
  target.innerHTML = '<p>static heading</p>' // ok: bugpilot/javascript/inner-html-assignment
  target.textContent = fragment // ok: bugpilot/javascript/inner-html-assignment
  target.outerHTML = '<hr>' + '<br>' // ok: bugpilot/javascript/inner-html-assignment
  return target
}

export function renderBanner(target, banner) {
  target.innerHTML = 'a' + banner // ruleid: bugpilot/javascript/inner-html-assignment
  target.outerHTML = `<section>${banner}</section>` // ruleid: bugpilot/javascript/inner-html-assignment
  target.innerHTML = `fixed text only` // ok: bugpilot/javascript/inner-html-assignment
  return target
}

export function writeDirectly(fragment) {
  document.write(fragment) // ruleid: bugpilot/javascript/inner-html-assignment
  document.write('<br>') // ok: bugpilot/javascript/inner-html-assignment
  document.writeln(fragment + '<br>') // ruleid: bugpilot/javascript/inner-html-assignment
  return fragment
}
