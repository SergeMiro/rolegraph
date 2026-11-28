export function FieldError({ name, errors }: { name: string; errors: Record<string, string> }) {
  return errors[name] ? (
    <span role="alert" id={`${name}-error`}>
      {errors[name]}
    </span>
  ) : null;
}
