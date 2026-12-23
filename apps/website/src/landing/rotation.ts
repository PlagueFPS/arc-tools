import { Stream } from "effect";

/** Whether the visitor can see the chat and is reading its newest line. */
const isFollowingChat = () => {
  const chat = document.getElementById("chat-preview");
  const feed = document.getElementById("chat-feed");

  if (document.hidden || !chat || !feed) return false;
  const bounds = chat.getBoundingClientRect();

  return (
    bounds.bottom > 0 &&
    bounds.top < innerHeight &&
    feed.scrollHeight - feed.scrollTop - feed.clientHeight < 32
  );
};

/** Emits each time the sample chat may show another line. */
export const chatTicks = Stream.tick("2400 millis").pipe(
  Stream.drop(1),
  Stream.filter(isFollowingChat),
);
