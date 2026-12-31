export default function CrewPersonnelCell({ members }: { members: string[] }) {
  return <td className="crew-personnel">
    {members.length ? members.map((name, index) => <div key={index}>{name}</div>) : <div>—</div>}
  </td>;
}
