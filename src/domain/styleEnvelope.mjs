// Evidence travels inside the formal Markdown resource, but is not editor copy.
export function styleBody(text='') { return String(text).replace(/\n?<!-- mana-style-profile-v2:[A-Za-z0-9+/=]+ -->\s*$/u,'').replace(/\n?<!-- mana-style-profile-v2:[A-Za-z0-9+/=]+ -->/gu,''); }
export function styleEdit(text,baseline='') {
 if(text===styleBody(baseline))return baseline;
 const archive=String(baseline).match(/<!-- mana-style-profile-v2:[A-Za-z0-9+/=]+ -->\s*$/u)?.[0];
 // Retain provenance, with its old body hash. It is explicitly stale for new copy.
 return archive?text+'\n'+archive:text;
}
