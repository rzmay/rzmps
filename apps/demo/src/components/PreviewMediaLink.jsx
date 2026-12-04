import PropTypes from 'prop-types';
import { useEffect, useRef, useState } from 'react';
import { observePreviewMedia } from 'examples/utils/previewMedia.js';

/** The live demo exposes published media alongside its existing source links. */
export default function PreviewMediaLink({ id }) {
  const element = useRef(null);
  const [media, setMedia] = useState(null);
  useEffect(() => observePreviewMedia(element.current, id, setMedia), [id]);
  return (
    <span ref={element}>
      {media ? <a href={media.video} target="_blank" rel="noreferrer">Video preview</a> :
        <span role="status">Video preview unavailable</span>}
    </span>
  );
}

PreviewMediaLink.propTypes = { id: PropTypes.string };
