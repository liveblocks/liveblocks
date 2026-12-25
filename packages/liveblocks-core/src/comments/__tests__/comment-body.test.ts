import { describe, expect, test, vi } from "vitest";

import type { ResolveGroupsInfoArgs, ResolveUsersArgs } from "../../client";
import type { CommentBody } from "../../protocol/Comments";
import {
  getMentionsFromCommentBody,
  stringifyCommentBody,
} from "../comment-body";

function capitalize(string: string) {
  return string.charAt(0).toUpperCase() + string.slice(1);
}

const commentBody: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      children: [
        { text: "Hello " },
        { text: "world", bold: true },
        { text: " and " },
        { type: "mention", kind: "user", id: "chris" },
      ],
    },
  ],
};

const commentBodyWithMultipleParagraphs: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      children: [
        { text: "Hello " },
        { text: "world", italic: true, bold: true },
        { text: ", " },
        { type: "mention", kind: "user", id: "vincent" },
        { text: " and " },
        { type: "mention", kind: "group", id: "engineering" },
      ],
    },
    {
      type: "paragraph",
      children: [
        {
          type: "link",
          url: "https://liveblocks.io",
        },
      ],
    },
    {
      type: "paragraph",
      children: [
        {
          type: "link",
          url: "https://liveblocks.io",
          text: "Liveblocks",
        },
      ],
    },
  ],
};

const commentBodyEmpty: CommentBody = {
  version: 1,
  content: [],
};

const commentBodyWithEmptyParagraph: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      children: [],
    },
  ],
};

const commentBodyWithEmptyInlineElements: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      children: [
        { text: "" },
        { text: "", bold: true },
        { text: "", bold: true, italic: true, code: true, strikethrough: true },
      ],
    },
  ],
};

const commentBodyWithUnknownBlockElement: CommentBody = {
  version: 1,
  content: [
    {
      // @ts-expect-error - Deliberately using an unknown block element
      type: "unknown",
      children: [{ text: "Hello " }, { text: "world", bold: true }],
    },
  ],
};

const commentBodyWithUnknownInlineElement: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      // @ts-expect-error - Deliberately using an unknown inline element
      children: [{ type: "unknown", code: "code" }],
    },
  ],
};

const commentBodyFixtures: [string, CommentBody][] = [
  ["a comment body", commentBody],
  [
    "a comment body with multiple paragraphs",
    commentBodyWithMultipleParagraphs,
  ],
  ["an empty comment body", commentBodyEmpty],
  ["a comment body with an empty paragraph", commentBodyWithEmptyParagraph],
  [
    "a comment body with empty inline elements",
    commentBodyWithEmptyInlineElements,
  ],
  [
    "a comment body with an unknown block element",
    commentBodyWithUnknownBlockElement,
  ],
  [
    "a comment body with an unknown inline element",
    commentBodyWithUnknownInlineElement,
  ],
];

const commentBodyWithMentions: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      children: [
        { text: "Hello " },
        { type: "mention", kind: "user", id: "chris" },
        { text: ", " },
        { type: "mention", kind: "user", id: "vincent" },
        { text: ", " },
        { type: "mention", kind: "user", id: "$unknownUser" },
        { text: " and " },
        { type: "mention", kind: "group", id: "engineering" },
      ],
    },
    {
      type: "paragraph",
      children: [
        { type: "mention", kind: "user", id: "nimesh" },
        {
          type: "mention",
          kind: "group",
          id: "here",
          userIds: ["nimesh", "florent"],
        },
        { type: "mention", kind: "group", id: "$unknownGroup" },
      ],
    },
  ],
};

const commentBodyWihValidUrls: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      children: [
        { text: "This is a " },
        { type: "link", url: "https://liveblocks.io", text: "link" },
        { text: " and " },
        {
          type: "link",
          url: "www.liveblocks.io/docs?query=123#hash",
        },
      ],
    },
  ],
};

const commentBodyWihInvalidUrls: CommentBody = {
  version: 1,
  content: [
    {
      type: "paragraph",
      children: [
        { text: "This is a " },
        { type: "link", url: "javascript:alert('xss')", text: "link" },
        { text: " and " },
        {
          type: "link",
          url: "data:text/html,<script>alert('xss')</script>",
          text: "another one",
        },
      ],
    },
  ],
};

function resolveUsers({ userIds }: ResolveUsersArgs) {
  return userIds.map((userId) => {
    if (userId.startsWith("$")) {
      return undefined;
    }

    return {
      name: capitalize(userId),
    };
  });
}

function resolveGroupsInfo({ groupIds }: ResolveGroupsInfoArgs) {
  return groupIds.map((groupId) => {
    if (groupId.startsWith("$")) {
      return undefined;
    }

    return {
      name: capitalize(groupId),
    };
  });
}

describe("getMentionsFromCommentBody", () => {
  test("returns an array of all mentions", () => {
    expect(getMentionsFromCommentBody(commentBodyWithMentions)).toEqual([
      { type: "mention", kind: "user", id: "chris" },
      { type: "mention", kind: "user", id: "vincent" },
      { type: "mention", kind: "user", id: "$unknownUser" },
      { type: "mention", kind: "group", id: "engineering" },
      { type: "mention", kind: "user", id: "nimesh" },
      {
        type: "mention",
        kind: "group",
        id: "here",
        userIds: ["nimesh", "florent"],
      },
      { type: "mention", kind: "group", id: "$unknownGroup" },
    ]);
  });

  test("returns an empty array if there are no mentions", () => {
    const commentBodyWithoutMentions: CommentBody = {
      version: 1,
      content: [
        {
          type: "paragraph",
          children: [
            { text: "Hello " },
            { text: "world", bold: true },
            { text: " and " },
            {
              type: "link",
              url: "https://liveblocks.io",
            },
          ],
        },
      ],
    };

    expect(getMentionsFromCommentBody(commentBodyWithoutMentions)).toEqual([]);
  });
});

describe("stringifyCommentBody", () => {
  const commentBodyFixturesStringifiedPlain = [
    "Hello world and @chris",
    "Hello world, @vincent and @engineering\nhttps://liveblocks.io\nLiveblocks",
    "",
    "",
    "",
    "",
    "",
  ].map(
    (stringified, index) =>
      [...commentBodyFixtures[index], stringified] as const
  );
  const commentBodyFixturesStringifiedHtml = [
    "<p>Hello <strong>world</strong> and <span data-mention>@chris</span></p>",
    '<p>Hello <em><strong>world</strong></em>, <span data-mention>@vincent</span> and <span data-mention>@engineering</span></p>\n<p><a href="https://liveblocks.io" target="_blank" rel="noopener noreferrer">https://liveblocks.io</a></p>\n<p><a href="https://liveblocks.io" target="_blank" rel="noopener noreferrer">Liveblocks</a></p>',
    "",
    "",
    "",
    "",
    "",
  ].map(
    (stringified, index) =>
      [...commentBodyFixtures[index], stringified] as const
  );
  const commentBodyFixturesStringifiedMarkdown = [
    "Hello **world** and @chris",
    "Hello _**world**_, @vincent and @engineering\n\n[https://liveblocks.io](https://liveblocks.io)\n\n[Liveblocks](https://liveblocks.io)",
    "",
    "",
    "",
    "",
    "",
  ].map(
    (stringified, index) =>
      [...commentBodyFixtures[index], stringified] as const
  );

  test.each(commentBodyFixturesStringifiedPlain)(
    "stringifies %s as plain text",
    async (_, commentBody, stringified) => {
      await expect(stringifyCommentBody(commentBody)).resolves.toBe(
        stringified
      );
    }
  );

  test.each(commentBodyFixturesStringifiedHtml)(
    "stringifies %s as HTML",
    async (_, commentBody, stringified) => {
      await expect(
        stringifyCommentBody(commentBody, { format: "html" })
      ).resolves.toBe(stringified);
    }
  );

  test.each(commentBodyFixturesStringifiedMarkdown)(
    "stringifies %s as Markdown",
    async (_, commentBody, stringified) => {
      await expect(
        stringifyCommentBody(commentBody, { format: "markdown" })
      ).resolves.toBe(stringified);
    }
  );

  test("should escape html entities - text", async () => {
    const commentBodyHtml: CommentBody = {
      version: 1,
      content: [
        {
          type: "paragraph",
          children: [{ text: "Trying with <b>inject html</b> !" }],
        },
      ],
    };

    await expect(
      stringifyCommentBody(commentBodyHtml, { format: "html" })
    ).resolves.toBe("<p>Trying with &lt;b&gt;inject html&lt;/b&gt; !</p>");
  });

  test("should escape html entities - link w/ text", async () => {
    const commentBodyHtml: CommentBody = {
      version: 1,
      content: [
        {
          type: "paragraph",
          children: [
            { text: "Trying with " },
            {
              type: "link",
              url: "https://www.liveblocks.io",
              text: "<script>injected script</script>",
            },
            { text: " !" },
          ],
        },
      ],
    };
    await expect(
      stringifyCommentBody(commentBodyHtml, { format: "html" })
    ).resolves.toBe(
      '<p>Trying with <a href="https://www.liveblocks.io" target="_blank" rel="noopener noreferrer">&lt;script&gt;injected script&lt;/script&gt;</a> !</p>'
    );
  });

  test("should escape html entities - mention w/ name", async () => {
    const commentBodyHtml: CommentBody = {
      version: 1,
      content: [
        {
          type: "paragraph",
          children: [
            { text: "Hello" },
            { text: " " },
            { type: "mention", kind: "user", id: "user-0" },
            { text: " " },
            { text: "!" },
          ],
        },
      ],
    };

    await expect(
      stringifyCommentBody(commentBodyHtml, {
        format: "html",
        resolveUsers: ({ userIds }) => {
          return userIds.map((userId) => {
            return {
              id: userId,
              name: "<style>injected style</style>",
            };
          });
        },
      })
    ).resolves.toBe(
      "<p>Hello <span data-mention>@&lt;style&gt;injected style&lt;/style&gt;</span> !</p>"
    );
  });

  test("escapes html - in elements", async () => {
    const commentBodyHtml: CommentBody = {
      version: 1,
      content: [
        {
          type: "paragraph",
          children: [
            { text: "Hello " },
            { text: "<strong>world</strong>", bold: true, italic: true },
            { text: " and " },
            {
              type: "link",
              url: "https://liveblocks.io",
            },
          ],
        },
      ],
    };

    await expect(
      stringifyCommentBody(commentBodyHtml, { format: "html" })
    ).resolves.toBe(
      '<p>Hello <em><strong>&lt;strong&gt;world&lt;/strong&gt;</strong></em> and <a href="https://liveblocks.io" target="_blank" rel="noopener noreferrer">https://liveblocks.io</a></p>'
    );
  });

  test.each([
    ["hello", "`hello`", {}],
    [
      "snake_case * (x)[0] {x} # ! | ~ \\",
      "`snake_case * (x)[0] {x} # ! | ~ \\`",
      {},
    ],
    ["a`b", "``a`b``", {}],
    ["a``b`c", "```a``b`c```", {}],
    ["`hello`", "`` `hello` ``", {}],
    [" hello ", "`  hello  `", {}],
    ["   ", "`   `", {}],
    ["a_b", "**`a_b`**", { bold: true }],
    ["a_b", "_`a_b`_", { italic: true }],
    ["a_b", "~~`a_b`~~", { strikethrough: true }],
    [
      "a_b",
      "~~_**`a_b`**_~~",
      { bold: true, italic: true, strikethrough: true },
    ],
  ])("serializes inline code %j as Markdown", async (text, expected, marks) => {
    const body: CommentBody = {
      version: 1,
      content: [
        { type: "paragraph", children: [{ text, code: true, ...marks }] },
      ],
    };

    await expect(
      stringifyCommentBody(body, { format: "markdown" })
    ).resolves.toBe(expected);
  });

  test.each([
    ["hello ", "say**hello** world", { bold: true }],
    [" hello", "say ~~hello~~world", { strikethrough: true }],
    [" hello ", "say _hello_ world", { italic: true }],
    [
      " hello ",
      "say ~~_**hello**_~~ world",
      { bold: true, italic: true, strikethrough: true },
    ],
    ["\n hello\t", "say\n **hello**\tworld", { bold: true }],
    [" a * b ", "say **a \\* b** world", { bold: true }],
    [" ", "say world", { bold: true, italic: true, strikethrough: true }],
  ])(
    "keeps whitespace around %j outside of Markdown formatting",
    async (text, expected, marks) => {
      const body: CommentBody = {
        version: 1,
        content: [
          {
            type: "paragraph",
            children: [{ text: "say" }, { text, ...marks }, { text: "world" }],
          },
        ],
      };

      await expect(
        stringifyCommentBody(body, { format: "markdown" })
      ).resolves.toBe(expected);
    }
  );

  test("escapes backslashes in Markdown formatting, links and mentions", async () => {
    const body: CommentBody = {
      version: 1,
      content: [
        {
          type: "paragraph",
          children: [
            { text: "C:\\", bold: true },
            { text: "a\\_b", italic: true },
            { type: "link", url: "https://example.com", text: "C:\\" },
            { type: "mention", kind: "user", id: "user" },
          ],
        },
      ],
    };

    await expect(
      stringifyCommentBody(body, {
        format: "markdown",
        resolveUsers: () => [{ name: "C:\\" }],
      })
    ).resolves.toBe(
      "**C:\\\\**_a\\\\\\_b_[C:\\\\](https://example.com)@C:\\\\"
    );
  });

  test("escapes Markdown", async () => {
    const commentBodyMarkdown: CommentBody = {
      version: 1,
      content: [
        {
          type: "paragraph",
          children: [
            { text: "Hello " },
            { text: "**world**", bold: true, italic: true },
            { text: " and " },
            {
              type: "link",
              url: "https://liveblocks.io",
            },
          ],
        },
      ],
    };

    await expect(
      stringifyCommentBody(commentBodyMarkdown, { format: "markdown" })
    ).resolves.toBe(
      "Hello _**\\*\\*world\\*\\***_ and [https://liveblocks.io](https://liveblocks.io)"
    );
  });

  test("should preserve valid URLs", async () => {
    await expect(
      stringifyCommentBody(commentBodyWihValidUrls, { format: "html" })
    ).resolves.toBe(
      '<p>This is a <a href="https://liveblocks.io" target="_blank" rel="noopener noreferrer">link</a> and <a href="https://www.liveblocks.io/docs?query=123#hash" target="_blank" rel="noopener noreferrer">www.liveblocks.io/docs?query=123#hash</a></p>'
    );
    await expect(
      stringifyCommentBody(commentBodyWihValidUrls, { format: "markdown" })
    ).resolves.toBe(
      "This is a [link](https://liveblocks.io) and [www.liveblocks.io/docs?query=123\\#hash](https://www.liveblocks.io/docs?query=123\\#hash)"
    );
    await expect(
      stringifyCommentBody(commentBodyWihValidUrls, { format: "plain" })
    ).resolves.toBe("This is a link and www.liveblocks.io/docs?query=123#hash");
  });

  test("should replace invalid URLs with plain text", async () => {
    await expect(
      stringifyCommentBody(commentBodyWihInvalidUrls, { format: "html" })
    ).resolves.toBe("<p>This is a link and another one</p>");
    await expect(
      stringifyCommentBody(commentBodyWihInvalidUrls, { format: "markdown" })
    ).resolves.toBe("This is a link and another one");
    await expect(
      stringifyCommentBody(commentBodyWihInvalidUrls, { format: "plain" })
    ).resolves.toBe("This is a link and another one");
  });

  const resolveInfoExpected = [
    [
      "plain text",
      "plain",
      "Hello @Chris, @Vincent, @$unknownUser and @Engineering\n@Nimesh@Here@$unknownGroup",
    ],
    [
      "HTML",
      "html",
      "<p>Hello <span data-mention>@Chris</span>, <span data-mention>@Vincent</span>, <span data-mention>@$unknownUser</span> and <span data-mention>@Engineering</span></p>\n<p><span data-mention>@Nimesh</span><span data-mention>@Here</span><span data-mention>@$unknownGroup</span></p>",
    ],
    [
      "Markdown",
      "markdown",
      "Hello @Chris, @Vincent, @$unknownUser and @Engineering\n\n@Nimesh@Here@$unknownGroup",
    ],
  ] as const;

  test.each(resolveInfoExpected)(
    "resolves users and groups as %s",
    async (_, format, stringified) => {
      await expect(
        stringifyCommentBody(commentBodyWithMentions, {
          format,
          resolveUsers,
          resolveGroupsInfo,
        })
      ).resolves.toBe(stringified);
    }
  );

  test("accepts a custom separator between blocks", async () => {
    await expect(
      stringifyCommentBody(commentBodyWithMultipleParagraphs, {
        separator: "\n\n\n",
      })
    ).resolves.toBe(
      "Hello world, @vincent and @engineering\n\n\nhttps://liveblocks.io\n\n\nLiveblocks"
    );
  });

  test("accepts custom elements", async () => {
    await expect(
      stringifyCommentBody(commentBodyWithMultipleParagraphs, {
        elements: {
          paragraph: ({ children }) => {
            // prettier-ignore
            return `<Paragraph>${children}</Paragraph>`;
          },
          text: ({ element }) => {
            return element.text;
          },
          link: ({ element, href }) => {
            // prettier-ignore
            return `<Link to="${href}">${element.text ?? element.url}</Link>`;
          },
          mention: ({ element }) => {
            // prettier-ignore
            return `<Mention>@${element.id}</Mention>`;
          },
        },
      })
    ).resolves.toBe(
      '<Paragraph>Hello world, <Mention>@vincent</Mention> and <Mention>@engineering</Mention></Paragraph>\n<Paragraph><Link to="https://liveblocks.io">https://liveblocks.io</Link></Paragraph>\n<Paragraph><Link to="https://liveblocks.io">Liveblocks</Link></Paragraph>'
    );
  });

  test("provides arguments to custom elements", async () => {
    const paragraph = vi.fn();
    const text = vi.fn();
    const link = vi.fn();
    const mention = vi.fn();

    await stringifyCommentBody(commentBodyWithMultipleParagraphs, {
      elements: {
        paragraph,
        text,
        link,
        mention,
      },
      resolveUsers,
      resolveGroupsInfo,
    });

    const firstParagraph = commentBodyWithMultipleParagraphs.content[0];
    const secondParagraph = commentBodyWithMultipleParagraphs.content[1];

    expect(paragraph).toHaveBeenNthCalledWith(
      1,
      {
        children: "",
        element: firstParagraph,
      },
      0
    );
    expect(paragraph).toHaveBeenNthCalledWith(
      2,
      {
        children: "",
        element: secondParagraph,
      },
      1
    );

    expect(text).toHaveBeenNthCalledWith(
      1,
      {
        element: firstParagraph.children[0],
      },
      0
    );
    expect(text).toHaveBeenNthCalledWith(
      2,
      {
        element: firstParagraph.children[1],
      },
      1
    );
    expect(text).toHaveBeenNthCalledWith(
      3,
      {
        element: firstParagraph.children[2],
      },
      2
    );

    expect(link).toHaveBeenNthCalledWith(
      1,
      {
        element: secondParagraph.children[0],
        href: "https://liveblocks.io",
      },
      0
    );

    expect(mention).toHaveBeenNthCalledWith(
      1,
      {
        element: firstParagraph.children[3],
        user: {
          name: "Vincent",
        },
      },
      3
    );

    expect(mention).toHaveBeenNthCalledWith(
      2,
      {
        element: firstParagraph.children[5],
        group: {
          name: "Engineering",
        },
      },
      5
    );
  });
});
