import React from 'react';
import { api } from '../services/api';
import { openHashtag, openMention, splitRichText } from '../utils/mentions';

interface Props {
  text: string;
  /** People saved as mentioned with this post / comment (exact profile links). */
  mentions?: { id: string; name: string }[];
  /** White text on video (reels, stories): a lighter blue that stays readable. */
  dark?: boolean;
  className?: string;
}

/**
 * Text with BLUE, tappable #hashtags (open the hashtag page) and @mentions (open the profile),
 * like Facebook / TikTok. Used for posts, comments, reel captions and stories.
 */
export const RichText: React.FC<Props> = ({ text, mentions, dark = false, className }) => {
  const parts = splitRichText(text || '');
  const tone = dark ? 'ec-tag-dark' : 'ec-tag';
  return (
    <span className={className}>
      {parts.map((part, index) => {
        if (part.kind === 'text') return <React.Fragment key={index}>{part.text}</React.Fragment>;
        const open = (event: React.MouseEvent | React.KeyboardEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (part.kind === 'hashtag') openHashtag(part.tag);
          else void openMention(part.name, mentions, () => api.getUsers());
        };
        return (
          <span
            key={index}
            role="link"
            tabIndex={0}
            onClick={open}
            onKeyDown={event => { if (event.key === 'Enter') open(event); }}
            className={`cursor-pointer font-semibold ${tone} hover:underline`}
            aria-label={part.kind === 'hashtag' ? `Posts with ${part.text}` : `Open ${part.name}'s profile`}
          >
            {part.text}
          </span>
        );
      })}
    </span>
  );
};
