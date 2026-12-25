export function Face({ index }: { index: number }) {
  index = index % 12;
  return (
    <span
      className="orgPortrait"
      data-portrait={index}
      style={{
        backgroundColor: ["#f7d7b6", "#d6e2c6", "#f4d7cf", "#d7ddea"][
          index % 4
        ],
      }}
      aria-hidden
    >
      <i
        style={{
          backgroundPosition:
            (index % 6) * 20 + "% " + (index >= 6 ? 100 : 0) + "%",
        }}
      />
    </span>
  );
}
