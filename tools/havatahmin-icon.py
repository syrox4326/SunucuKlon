"""HavaTahmin icon generator. Geometry is computed so every arm, branch and curve is exact."""
import math, os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'docs')
S = 1024

def squircle(size=S, n=5.0, steps=720):
    # superellipse |x|^n + |y|^n = 1: continuous curvature corners, like iOS app icons
    pts = []
    for i in range(steps):
        t = 2 * math.pi * i / steps
        c, s = math.cos(t), math.sin(t)
        x = math.copysign(abs(c) ** (2 / n), c)
        y = math.copysign(abs(s) ** (2 / n), s)
        pts.append((size / 2 + x * size / 2, size / 2 + y * size / 2))
    return 'M' + 'L'.join(f'{x:.2f},{y:.2f}' for x, y in pts) + 'Z'

def flake(cx, cy, R):
    """Six arms with one pair of branches each; round caps read well from 16 px to 1024 px."""
    arm, branch = [], []
    for k in range(6):
        a = math.radians(-90 + 60 * k)
        ex, ey = cx + R * math.cos(a), cy + R * math.sin(a)
        arm.append(f'M{cx:.1f},{cy:.1f}L{ex:.1f},{ey:.1f}')
        bx, by = cx + R * 0.56 * math.cos(a), cy + R * 0.56 * math.sin(a)
        for side in (-1, 1):
            b = a + side * math.radians(48)
            L = R * 0.36
            branch.append(f'M{bx:.1f},{by:.1f}L{bx + L * math.cos(b):.1f},{by + L * math.sin(b):.1f}')
    return ''.join(arm), ''.join(branch)

def svg(full_bleed=False):
    clip = '' if full_bleed else f'<clipPath id="c"><path d="{squircle()}"/></clipPath>'
    g_open = '<g>' if full_bleed else '<g clip-path="url(#c)">'
    arms, branches = flake(512, 408, 250)
    # snow cover: a soft hill that rises left to right, then a second, lighter drift behind it
    hill = 'M-20,812 C180,742 360,728 540,752 C720,776 860,742 1044,700 L1044,1044 L-20,1044 Z'
    drift = 'M-20,770 C200,700 420,690 600,712 C780,734 900,690 1044,660 L1044,1044 L-20,1044 Z'
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}">
  <defs>
    {clip}
    <linearGradient id="sky" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="#0B2E63"/>
      <stop offset="0.55" stop-color="#1F5FB0"/>
      <stop offset="1" stop-color="#5AA2EA"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.38" r="0.5">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="ice" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#DDEEFF"/>
    </linearGradient>
    <linearGradient id="snow" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#CFE4F8"/>
    </linearGradient>
    <linearGradient id="drift" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#BFD9F3"/>
      <stop offset="1" stop-color="#9CC3EA"/>
    </linearGradient>
    <filter id="lift" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#06214A" flood-opacity="0.35"/>
    </filter>
    <filter id="hillShade" x="-5%" y="-20%" width="110%" height="140%">
      <feDropShadow dx="0" dy="-6" stdDeviation="10" flood-color="#06214A" flood-opacity="0.18"/>
    </filter>
  </defs>
  {g_open}
    <rect width="{S}" height="{S}" fill="url(#sky)"/>
    <rect width="{S}" height="{S}" fill="url(#glow)"/>
    <path d="{drift}" fill="url(#drift)" opacity="0.9"/>
    <path d="{hill}" fill="url(#snow)" filter="url(#hillShade)"/>
    <g filter="url(#lift)" fill="none" stroke="url(#ice)" stroke-linecap="round" stroke-linejoin="round">
      <path d="{arms}" stroke-width="52"/>
      <path d="{branches}" stroke-width="40"/>
      <circle cx="512" cy="408" r="38" fill="url(#ice)" stroke="none"/>
    </g>
  </g>
</svg>
'''

def mark():
    """Monochrome glyph for small UI use (inherits currentColor)."""
    arms, branches = flake(12, 11, 7.2)
    return arms, branches

if __name__ == '__main__':
    open(f'{OUT}/icon.svg', 'w').write(svg(False))
    os.makedirs(f'{OUT}/icons', exist_ok=True)
    open(f'{OUT}/icons/icon-full.svg', 'w').write(svg(True))
    a, b = mark()
    print('MARK_ARMS', a)
    print('MARK_BRANCHES', b)
