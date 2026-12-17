## Decision
Normalize CRLF, CR, NEL, U+2028 and U+2029 within each part before joining all parts with one LF per boundary. Empty parts retain their boundaries. Compare the resulting untrimmed text; publication continues to trim the matched result. This retains the pre-existing explicit separator semantics rather than treating parts as arbitrary byte chunks. It avoids fabricating a CRLF from a part and a separator.

## Risk
Peer histories using different segmentation may be rejected; this is a conservative adapter-specific consistency rule, not an A2A authenticity guarantee.
